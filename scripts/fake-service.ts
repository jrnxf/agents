// The service that the UI work and the browser tests share. It starts a
// throwaway Postgres, applies the migrations, loads the fixture agents and
// plays recorded runs with the fake runner. No model runs and no real key is
// used.
//
// Three fixture agents play their own recordings, for the controls and the
// steps of the run view:
// - `ask-agent` asks before it saves a note. An approval plays the recorded
//   run of an approval, and a denial plays the recorded run of a denial. With
//   the input "two" it asks for two calls in one turn.
// - `failing-tool` runs its tool handler, so its run fails at step 4. A retry
//   from that step plays echo-read. With the input "no-result" it plays a run
//   that ends with no valid result.
// - `workspace-agent` runs its tool handlers in the sandbox of the options:
//   two commands, a search, a read and an edit, then a result with the link
//   of a pull request. A service with no sandbox leaves this agent out.
// Every other agent plays the recording of the options.
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { loadConfig } from "../platform/config"
import { listApprovals } from "../platform/db/approvals"
import { beginToolCall, finishToolCall } from "../platform/db/ledger"
import { createDb, type Db } from "../platform/db/pool"
import { listenTicketChanges } from "../platform/db/ticket-changes"
import { migrate } from "../platform/db/migrate"
import { startServer } from "../platform/http/server"
import { loadRegistry, type Registry } from "../platform/registry"
import { createExecutor } from "../platform/runs/executor"
import {
  createFakeRunner,
  defaultFixtureDir,
  type FakeRunnerDeps,
} from "../platform/runtime/fake-runner"
import {
  RunNotLiveError,
  type RunHandle,
  type Runner,
} from "../platform/runtime/runner"
import type { Sandbox } from "../platform/sandbox"
import { publishTicketChange } from "../platform/tickets/changes"
import { startTriggers, type Triggers } from "../platform/triggers/queue"

import { startPostgres } from "../platform/testing/postgres"
import { workspaceFiles } from "../tests/fixtures/workspace-repo"
import { fakeMirrors } from "../tests/support/mirrors"

export type FakeServiceOptions = {
  /** The port to listen on. 0 asks the system for a free one. */
  port?: number
  /**
   * A recording of tests/fixtures/sdk, played for each run of an agent with
   * no recordings of its own (see the top of this file).
   */
  recording: string
  /** Milliseconds between two messages of a recording. */
  delayMs: number
  /** Milliseconds before a text or thinking delta. The default is delayMs. */
  deltaDelayMs?: number
  /** The built UI. The default is web/dist. */
  staticDir?: string
  /**
   * The sandbox of the agents with a workspace. With none, the service leaves
   * those agents out, as their runs cannot start.
   */
  sandbox?: Sandbox
}

export type FakeService = {
  readonly url: string
  /**
   * Stops the service and starts it again on the same port and the same
   * database, as a restart of the real service does.
   */
  restart(): Promise<void>
  stop(): Promise<void>
}

// The origin check of the service needs the port in the config, so the port
// must be known before the server starts. A short bind finds a free one.
async function freePort(): Promise<number> {
  const probe = Bun.serve({ port: 0, fetch: () => new Response("") })
  const port = probe.port
  if (port === undefined) throw new Error("No free port")
  await probe.stop(true)
  return port
}

async function recordedLines(dir: string, name: string): Promise<string[]> {
  const text = await readFile(join(dir, `${name}.jsonl`), "utf8")
  return text.split("\n").filter((line) => line.trim() !== "")
}

// ask-two.resume was recorded with `reason` in the match key, so it ends with
// a second defer of the repeat call. Under the rule of spec 5.7 that call
// runs at once. This writes that stream from the recorded lines: the resume
// up to the repeat call, then the result of the call and the end of the run
// from ask-two.resume-2. platform/controls/approvals.test.ts plays the same
// lines.
const twoApproved = "ask-two.resume-approved"

async function writeTwoApproved(dir: string): Promise<void> {
  const resume = await recordedLines(dir, "ask-two.resume")
  const end = await recordedLines(dir, "ask-two.resume-2")
  const lines = [...resume.slice(0, 32), ...end.slice(4, 5), ...end.slice(6)]
  await writeFile(join(dir, `${twoApproved}.jsonl`), `${lines.join("\n")}\n`)
}

// A run that ends with no valid result, as when the model cannot fill the
// schema of its result. Its one text names the fix in a code span, so the
// end card of the run view shows the words of the model and the command.
// The init is the one of notes-plan, so the tools of failing-tool match.
export const noResultInput = "no-result"
export const noResultText =
  "The feeds key is empty, so there is nothing to read. Add feed URLs with `agents store set failing-tool feeds '[...]'`, then start the run again."
const noResult = "no-result"

async function writeNoResult(dir: string): Promise<void> {
  const [init] = await recordedLines(dir, "notes-plan")
  const text = (await recordedLines(dir, "text")).map(
    (line) => JSON.parse(line) as Record<string, unknown>
  )
  const isDelta = (m: Record<string, unknown>) =>
    m.type === "stream_event" &&
    (m.event as { type?: string }).type === "content_block_delta"
  const firstDelta = text.findIndex(isDelta)
  const delta = structuredClone(text[firstDelta]!) as {
    event: { delta: { text: string } }
  }
  delta.event.delta.text = noResultText
  const lines: unknown[] = []
  for (const [index, message] of text.entries()) {
    if (message.type === "system" && message.subtype === "init") continue
    if (isDelta(message)) {
      if (index === firstDelta) lines.push(delta)
      continue
    }
    if (message.type === "assistant") {
      const next = structuredClone(message) as {
        message: { content: { type: string; text?: string }[] }
      }
      next.message.content = [{ type: "text", text: noResultText }]
      lines.push(next)
      continue
    }
    if (message.type === "result") {
      // A failed result has no `result` field.
      const rest: Record<string, unknown> = { ...message }
      delete rest.result
      lines.push({
        ...rest,
        subtype: "error_max_structured_output_retries",
        is_error: true,
        errors: ["The model did not give a valid result after 2 tries."],
      })
      continue
    }
    lines.push(message)
  }
  const body = [init, ...lines.map((line) => JSON.stringify(line))]
  await writeFile(join(dir, `${noResult}.jsonl`), `${body.join("\n")}\n`)
}

// The run of workspace-agent, joined from three recordings, as no one
// recording holds all of it: the two commands of workspace-shell, the search,
// the read and the edit of workspace-files, and the result of
// structured-output, here with the link of a pull request. No recording calls
// `pr.open` yet (see recordPullRequest). Each recording numbers its tool calls and its messages from
// 01, so the later parts get ids of their own.
const workspaceFlow = "workspace-flow"
export const workspaceResult = {
  sentence: "The greeting says Hi now.",
  foldLabel: "pull request opened",
  url: "https://github.com/example/harbor/pull/7",
}

type ResultPart = {
  type: string
  event?: { delta?: { type: string; partial_json?: string } }
  message?: { content: { type: string; input?: unknown }[] }
  structured_output?: unknown
}

async function writeWorkspaceFlow(dir: string): Promise<void> {
  const [init = "", ...shell] = (
    await recordedLines(dir, "workspace-shell")
  ).slice(0, 25)
  // From the first model call to the status after the result of the edit.
  const files = (await recordedLines(dir, "workspace-files")).slice(3, 45)
  const result = (await recordedLines(dir, "structured-output")).slice(2)
  const withOwnIds = (lines: string[], part: string) =>
    lines.map((line) => line.replaceAll("_fixture_", `_${part}_`))

  const first = JSON.parse(init) as { tools: string[] }
  first.tools.push("StructuredOutput")
  // The input of the result call comes as deltas, as a whole and in the
  // result message. One delta takes the place of all of them.
  let sent = false
  const end = withOwnIds(result, "result").flatMap((line) => {
    const message = JSON.parse(line) as ResultPart
    const delta = message.event?.delta
    if (delta?.type === "input_json_delta") {
      if (sent) return []
      sent = true
      delta.partial_json = JSON.stringify(workspaceResult)
    }
    for (const content of message.message?.content ?? []) {
      if (content.type === "tool_use") content.input = workspaceResult
    }
    if (message.type === "result") message.structured_output = workspaceResult
    return [JSON.stringify(message)]
  })
  const body = [
    JSON.stringify(first),
    ...shell,
    ...withOwnIds(files, "files"),
    ...end,
  ]
  await writeFile(join(dir, `${workspaceFlow}.jsonl`), `${body.join("\n")}\n`)
}

// No recording calls `pr.open` yet, so the service writes the record that
// its call would leave. A run with a workspace links only the pull request
// of that record, not the link of its result (M4 6.7).
async function recordPullRequest(db: Db, runId: string): Promise<void> {
  const toolUseId = "toolu_pr_open"
  await beginToolCall(db, {
    runId,
    toolUseId,
    toolName: "pr.open",
    effect: "write",
    input: { title: "Say Hi", body: "The greeting says Hi now." },
  })
  await finishToolCall(db, runId, toolUseId, 1, {
    state: "done",
    source: "handler",
    output: JSON.stringify({ url: workspaceResult.url }),
    isError: false,
    error: null,
  })
}

// A handle for a stream that starts after a read of the database. The run
// takes no steer before its stream starts.
function lateHandle(runId: string, ready: Promise<RunHandle>): RunHandle {
  let handle: RunHandle | null = null
  void ready.then((started) => (handle = started))
  return {
    events: {
      async *[Symbol.asyncIterator]() {
        yield* (await ready).events
      },
    },
    outcome: ready.then((started) => started.outcome),
    steer(text) {
      if (handle === null) throw new RunNotLiveError(runId)
      return handle.steer(text)
    },
    removeSteer: async (id) => (await ready).removeSteer(id),
    interrupt: async () => (await ready).interrupt(),
  }
}

// One runner for all fixture agents. The fake runner picks its recordings by
// agent only, and it does not see the answer of the owner. This runner picks
// by the input of the run too, and reads the answer before a resume.
function fixtureRunner(
  db: Db,
  base: Omit<FakeRunnerDeps, "recordings" | "runTools">,
  recording: string
): Runner {
  const play = (
    start: string,
    resumes: string[] = [],
    runTools = false
  ): Runner =>
    createFakeRunner({ ...base, recordings: { start, resumes }, runTools })
  const fallback = play(recording)
  const failing = play("notes-plan", ["echo-read"], true)
  const failingNoResult = play(noResult)
  const askTwo = play("ask-two.start", [twoApproved])
  const askApproved = play("defer-allow.start", ["defer-allow.resume"])
  const askDenied = play("defer-allow.start", ["defer-deny.resume"])
  // Its tools need no approval, so its run has no resume.
  const workspace = play(workspaceFlow, [], true)
  // The runs that started with two calls in one turn.
  const twoCalls = new Set<string>()

  return {
    start(input) {
      if (input.agent.id === "failing-tool") {
        return input.context.input === noResultInput
          ? failingNoResult.start(input)
          : failing.start(input)
      }
      if (input.agent.id === "workspace-agent") {
        return lateHandle(
          input.run.id,
          recordPullRequest(db, input.run.id).then(() => workspace.start(input))
        )
      }
      if (input.agent.id !== "ask-agent") return fallback.start(input)
      if (input.context.input !== "two") return askApproved.start(input)
      twoCalls.add(input.run.id)
      return askTwo.start(input)
    },
    resume(input) {
      if (input.agent.id === "failing-tool") return failing.resume(input)
      if (input.agent.id !== "ask-agent") return fallback.resume(input)
      if (twoCalls.has(input.run.id)) return askTwo.resume(input)
      const denied = listApprovals(db, input.run.id).then(
        (approvals) => approvals.some((a) => a.state === "denied"),
        // The stream of an approval also ends the run, so a failed read
        // leaves no run open.
        () => false
      )
      return lateHandle(
        input.run.id,
        denied.then((yes) => (yes ? askDenied : askApproved).resume(input))
      )
    },
  }
}

function withoutWorkspaces(registry: Registry): Registry {
  const hidden = new Set(
    registry
      .agents()
      .filter((agent) => agent.workspace !== undefined)
      .map((agent) => agent.id)
  )
  const shown = (entry: { id: string }) => !hidden.has(entry.id)
  const list = registry.list().filter(shown)
  const agents = registry.agents().filter(shown)
  const unlessHidden =
    <T>(read: (id: string) => T | undefined) =>
    (id: string) =>
      hidden.has(id) ? undefined : read(id)
  // The rest, such as the folder and the missing env of an agent, stays.
  return {
    ...registry,
    list: () => list,
    agents: () => agents,
    get: unlessHidden(registry.get),
    getAgent: unlessHidden(registry.getAgent),
    source: unlessHidden(registry.source),
  }
}

type App = {
  readonly url: string
  stop(): Promise<void>
}

// The part of the service that a restart stops and starts again: the pool,
// the executor, the server and the queue. Postgres and the recordings stay.
async function startApp(
  databaseUrl: string,
  port: number,
  fixtureDir: string,
  options: FakeServiceOptions
): Promise<App> {
  let db: ReturnType<typeof createDb> | undefined
  let server: ReturnType<typeof startServer> | undefined
  let executor: ReturnType<typeof createExecutor> | undefined
  let triggers: Triggers | undefined
  let ticketChanges: ReturnType<typeof listenTicketChanges> | undefined
  try {
    const config = loadConfig({
      DATABASE_URL: databaseUrl,
      PUBLIC_ORIGIN: `http://127.0.0.1:${port}`,
      LISTEN_PORT: String(port),
      // The Usage screen needs a cap to show the agent plan dollars against.
      AGENT_PLAN_USD_PER_WEEK: "20",
    })
    await migrate(config.databaseUrl)
    const { sandbox } = options
    const fixtures = await loadRegistry(
      join(import.meta.dir, "../tests/fixtures/agents")
    )
    const registry =
      sandbox === undefined ? withoutWorkspaces(fixtures) : fixtures
    db = createDb(config.databaseUrl)
    executor = createExecutor({
      db,
      registry,
      runner: fixtureRunner(
        db,
        {
          fixtureDir,
          delayMs: options.delayMs,
          deltaDelayMs: options.deltaDelayMs,
        },
        options.recording
      ),
      liveRunLimit: config.liveRunLimit,
      sandbox,
      mirrors: fakeMirrors({ files: workspaceFiles }).mirrors,
    })
    server = startServer({
      config,
      deps: { registry, db, executor, sandbox },
      staticDir: options.staticDir ?? join(import.meta.dir, "../web/dist"),
    })
    triggers = await startTriggers({
      databaseUrl: config.databaseUrl,
      db,
      registry,
      executor,
    })
    ticketChanges = listenTicketChanges(config.databaseUrl, publishTicketChange)
  } catch (error) {
    await ticketChanges?.stop()
    await triggers?.stop()
    await server?.stop()
    await executor?.close()
    await db?.close()
    throw error
  }
  const running = { server, db, executor, triggers, ticketChanges }
  return {
    url: running.server.url,
    async stop() {
      // The queue stops first, so no slot starts a run during the stop.
      await running.triggers.stop()
      // The live runs end first: they write to the pool. A new run gets 503
      // once the executor is closed. The pool closes after the server.
      await running.executor.close()
      await running.server.stop()
      await running.ticketChanges.stop()
      await running.db.close()
    },
  }
}

export async function startFakeService(
  options: FakeServiceOptions
): Promise<FakeService> {
  const port = options.port ?? (await freePort())
  // The recordings, plus the stream that this file writes next to them.
  const fixtureDir = await mkdtemp(join(tmpdir(), "fake-service-"))
  const postgres = await startPostgres().catch(async (error: unknown) => {
    await rm(fixtureDir, { recursive: true, force: true })
    throw error
  })
  let app: App
  try {
    await cp(defaultFixtureDir, fixtureDir, { recursive: true })
    await writeTwoApproved(fixtureDir)
    await writeNoResult(fixtureDir)
    await writeWorkspaceFlow(fixtureDir)
    app = await startApp(postgres.url, port, fixtureDir, options)
  } catch (error) {
    await postgres.stop()
    await rm(fixtureDir, { recursive: true, force: true })
    throw error
  }
  return {
    url: app.url,
    async restart() {
      await app.stop()
      app = await startApp(postgres.url, port, fixtureDir, options)
    },
    async stop() {
      await app.stop()
      await postgres.stop()
      await rm(fixtureDir, { recursive: true, force: true })
    },
  }
}
