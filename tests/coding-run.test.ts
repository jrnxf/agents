// One whole run of a coding agent on the path of design B (M4 10), with no
// model and no container: Postgres, the fake runner, the fake sandbox with
// its commands run on this machine, real git, and a local bare repository
// as "GitHub".
//
// The bug it catches: "the owner approves the pull request card of a coding
// run, and the pull request on GitHub does not hold the work that the card
// showed, or no pull request opens". The other tests prove each step alone:
// the clone (platform/repo/mirror.test.ts), the card and the check of the
// approval (platform/runs/approvals.test.ts), `claude` in its container
// (platform/runs/sandboxed.test.ts). This one joins them.
//
// The recordings: the first stream is the live run of sandbox-builtins
// (Glob, Grep, Read, Edit, Write, Skill, a subagent and Bash), then the
// deferred call of defer-allow.start, made a call of pr.open. The resume is
// defer-allow.resume, made the same way. The built-in calls run in `claude`,
// not in the service, so a stand-in for `claude` makes their commit in the
// workspace when the runner attaches it.

import { toSdkName } from "@jrnxf/agents/chat/protocol"
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { generateKeyPairSync } from "node:crypto"
import { mkdirSync, realpathSync, writeFileSync } from "node:fs"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { createApprovals } from "@/platform/controls/approvals"
import { listApprovals } from "@/platform/db/approvals"
import { getToolCall } from "@/platform/db/ledger"
import { migrate } from "@/platform/db/migrate"
import { createDb, type Db } from "@/platform/db/pool"
import { getRun, readEventsAfter, type RunRecord } from "@/platform/db/runs"
import { createGitHubClient } from "@/platform/github/app"
import { createFakeModelProxy } from "@/platform/model-proxy/fake"
import { loadRegistry } from "@/platform/registry"
import { createMirrors } from "@/platform/repo/mirror"
import { createExecutor, type Executor } from "@/platform/runs/executor"
import { bundledCliVersion } from "@/platform/runtime/child-detail"
import { createFakeRunner } from "@/platform/runtime/fake-runner"
import {
  createFakeSandbox,
  type CommandStatus,
  type Sandbox,
} from "@/platform/sandbox"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"
import { makeBareRepository } from "@/tests/live/sandbox-harness"
import { startFakeGitHub, type FakeGitHub } from "@/tests/support/fake-github"
import { addGitRoutes, type GitGitHub } from "@/tests/support/git-github"

const REPOSITORY = "example/coding"
const PR_TOOL = toSdkName("pr.open")
const PR_CALL = "toolu_fixture_pr"
// The session of sandbox-builtins. defer-allow has another one.
const SESSION = "00000000-0000-4000-8000-000000000002"
const prInput = {
  title: "Add the two numbers in sum",
  body: "sum took b from a. It adds them now.",
}

const files: Record<string, string> = {
  "package.json": '{ "name": "coding", "private": true }\n',
  "src/sum.ts":
    "export function sum(a: number, b: number): number {\n  return a - b\n}\n",
}
const fixed =
  "export function sum(a: number, b: number): number {\n  return a + b\n}\n"

// No config of this machine changes what git does here.
const gitEnv = {
  PATH: process.env.PATH ?? "",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_AUTHOR_NAME: "Agent",
  GIT_AUTHOR_EMAIL: "agent@example.com",
  GIT_COMMITTER_NAME: "Agent",
  GIT_COMMITTER_EMAIL: "agent@example.com",
}

let postgres: TestPostgres
let db: Db
let root: string
let fixtureDir: string
let github: FakeGitHub
let repo: GitGitHub
let executor: Executor

beforeAll(async () => {
  postgres = await startPostgres()
  await migrate(postgres.url)
  db = createDb(postgres.url)
  root = realpathSync(await mkdtemp(join(tmpdir(), "coding-run-")))
  fixtureDir = join(root, "recordings")
  mkdirSync(fixtureDir)
  await writeRecordings()
  const bare = makeBareRepository(root, files)
  github = startFakeGitHub({ installed: [REPOSITORY] })
  repo = addGitRoutes(github, bare, "example/coding")
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 })
  // The stock load of a folder of agents: the fixture is one file there.
  const registry = await loadRegistry(
    join(import.meta.dir, "fixtures/workspace-agents"),
    { GITHUB_APP_ID: "1", GITHUB_APP_PRIVATE_KEY: "set" },
  )
  executor = createExecutor({
    db,
    registry,
    liveRunLimit: 4,
    log: () => undefined,
    sandbox: hostSandbox(),
    // The egress proxy of each run, with no process: no command here
    // reaches the network.
    egress: {
      start: async (runId, network) =>
        network.level === "none" ? undefined : { socketDir: join(root, runId) },
      stop: async () => {},
      remove: async () => {},
      log: async () => [],
      list: async () => [],
    },
    modelProxy: createFakeModelProxy(),
    mirrors: createMirrors({
      dir: join(root, "mirrors"),
      remoteUrl: () => bare,
    }),
    github: createGitHubClient(
      { appId: 1, privateKey },
      { apiUrl: github.url },
    ),
    runner: createFakeRunner({
      recordings: { start: "coding.start", resumes: ["coding.resume"] },
      fixtureDir,
      runTools: true,
    }),
  })
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await executor?.close()
  await github?.stop()
  await db?.close()
  await postgres?.stop()
  await rm(root, { recursive: true, force: true })
})

type Message = Record<string, unknown>

async function load(name: string): Promise<Message[]> {
  const text = await readFile(
    join(import.meta.dir, "fixtures/sdk", `${name}.jsonl`),
    "utf8",
  )
  return text
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as Message)
}

// The deferred call of a defer-allow recording, made the call of pr.open.
function asPrOpen(value: unknown): unknown {
  if (typeof value === "string") {
    return value
      .replaceAll("mcp__demo__save_note", PR_TOOL)
      .replaceAll("toolu_fixture_01", PR_CALL)
      .replaceAll("00000000-0000-4000-8000-000000000001", SESSION)
  }
  if (Array.isArray(value)) return value.map(asPrOpen)
  if (typeof value !== "object" || value === null) return value
  const out: Message = {}
  for (const [key, item] of Object.entries(value)) out[key] = asPrOpen(item)
  if (out.name === PR_TOOL && "input" in out) out.input = prInput
  if (out.type === "tool_result" && out.tool_use_id === PR_CALL) {
    out.content = [{ type: "text", text: "Opened the pull request." }]
  }
  return out
}

async function writeRecordings() {
  const builtins = await load("sandbox-builtins")
  const init = builtins.find((m) => m.subtype === "init")
  const tools = [...((init?.tools as string[] | undefined) ?? []), PR_TOOL]
  const withTools = (m: Message) => (m.subtype === "init" ? { ...m, tools } : m)
  // The work of sandbox-builtins up to its last result, then the turn that
  // calls pr.open and ends deferred. The partial frames of that turn hold
  // the input of the old call, so they go. The partial frames of the builtins
  // go too: they are 186 of its 231 messages, the fake runner waits one timer
  // turn before each message, and the whole `assistant` message of each turn
  // holds the same calls and inputs.
  const end = builtins.findLastIndex((m) => m.type === "result")
  const deferred = (await load("defer-allow.start"))
    .filter(
      (m) =>
        !["system", "rate_limit_event", "stream_event"].includes(
          String(m.type),
        ),
    )
    .map(asPrOpen)
  const start = [
    ...builtins
      .slice(0, end)
      .filter((m) => m.type !== "stream_event")
      .map(withTools),
    ...deferred,
  ]
  const resume = (await load("defer-allow.resume"))
    .filter((m) => m.type !== "stream_event")
    .map((m) => withTools(asPrOpen(m) as Message))
  const lines = (all: unknown[]) =>
    `${all.map((m) => JSON.stringify(m)).join("\n")}\n`
  await writeFile(join(fixtureDir, "coding.start.jsonl"), lines(start))
  await writeFile(join(fixtureDir, "coding.resume.jsonl"), lines(resume))
}

function git(cwd: string, ...args: string[]): string {
  const result = Bun.spawnSync(["git", ...args], { cwd, env: gitEnv })
  if (!result.success) {
    // A kill by a signal has an empty stderr, so the message names the exit.
    throw new Error(
      `git ${args.join(" ")} failed (exit ${result.exitCode}, signal ${result.signalCode ?? "none"}): ${result.stderr}`,
    )
  }
  return result.stdout.toString().trim()
}

// The fake sandbox with the image of the pinned `claude`, whose commands run
// on this machine in a folder of the run in place of /work. Its `claude` is
// a stand-in: at the first start it commits the fix of the recorded Edit, and
// at the resume it commits again, after the card.
function hostSandbox(): Sandbox {
  const fake = createFakeSandbox({ claudeVersion: bundledCliVersion() })
  const calls = new Map<string, CommandStatus>()
  const starts = new Map<string, number>()
  const dirOf = (runId: string) => join(root, "sandboxes", runId)
  const here = (runId: string, text: string) =>
    text.replaceAll("/work/", `${dirOf(runId)}/`)
  return {
    ...fake,
    async create(runId, spec) {
      mkdirSync(dirOf(runId), { recursive: true })
      await fake.create(runId, spec)
    },
    async exec(runId, callId, command) {
      const result = Bun.spawnSync(
        ["sh", "-c", `{ ${here(runId, command)}\n} 2>&1`],
        { cwd: root, env: gitEnv },
      )
      calls.set(`${runId}/${callId}`, {
        state: "ended",
        exitCode: result.exitCode,
        timedOut: false,
        durationMs: 0,
        output: result.stdout.toString(),
      })
    },
    status: async (runId, callId) =>
      calls.get(`${runId}/${callId}`) ?? { state: "none" },
    async readFile(runId, path) {
      const file = Bun.file(here(runId, path))
      return (await file.exists()) ? await file.bytes() : undefined
    },
    async writeFile(runId, path, bytes) {
      await Bun.write(here(runId, path), bytes)
    },
    attach(runId, command, options) {
      const count = (starts.get(runId) ?? 0) + 1
      starts.set(runId, count)
      const work = join(dirOf(runId), "repo")
      if (count === 1) {
        writeFileSync(join(work, "src/sum.ts"), fixed)
        git(work, "commit", "--quiet", "-am", "Add in sum")
      } else {
        writeFileSync(join(work, "LATER.md"), "Written after the card.\n")
        git(work, "add", "LATER.md")
        git(work, "commit", "--quiet", "-m", "After the card")
      }
      return fake.attach(runId, command, options)
    },
  }
}

async function until(
  what: string,
  check: () => Promise<RunRecord | null>,
): Promise<RunRecord> {
  const deadline = Date.now() + 20_000
  for (;;) {
    const found = await check()
    if (found !== null) return found
    if (Date.now() > deadline) throw new Error(`Timed out: ${what}`)
    await Bun.sleep(10)
  }
}

const settled = (runId: string, states: string[]) =>
  until(`the run in ${states.join(" or ")}`, async () => {
    const run = await getRun(db, runId)
    return run !== null && states.includes(run.state) ? run : null
  })

// The run is real work: about 45 `git` processes, 56 recorded messages and 74
// queries. It takes 0.6s on an idle Linux machine, and the time grows with the
// load, since most of it is the start of processes. At a load of about 10
// times the cores (a preflight with its other gates) 50 runs took 8s at the
// median and 17.5s at most, which is over the default limit of 5s. Each wait
// inside the test ends after 20s, so a hang still fails soon.
describe("a whole run of the coding agent", () => {
  test("edits, commits, waits at the pr.open card, and opens one pull request with the approved work", async () => {
    const submitted = await executor.submit({
      agentId: "coding-fixture",
      trigger: { kind: "manual" },
      input: "Fix the failing test of src/sum.ts.",
    })
    const runId = submitted.id

    const waiting = await settled(runId, ["waiting", "failed", "succeeded"])
    expect(waiting.failureMessage ?? null).toBeNull()
    expect(waiting.state).toBe("waiting")
    const [card, ...more] = await listApprovals(db, runId)
    expect(more).toEqual([])
    expect(card?.toolName).toBe("pr.open")
    // The card shows the files that the service read from the workspace.
    expect(card?.body).toContain("`src/sum.ts` (modified, +1 −1)")
    const approved = card?.commit ?? ""
    expect(approved).toMatch(/^[0-9a-f]{40}$/)
    // Nothing reached "GitHub" before the answer.
    expect(repo.pulls).toEqual([])

    await createApprovals({ db, executor }).answer(card?.id ?? "", {
      decision: "approve",
    })
    const run = await settled(runId, ["succeeded", "failed"])
    await executor.idle()

    expect(run.failureMessage ?? null).toBeNull()
    expect(run.state).toBe("succeeded")
    expect(run.resultUrl).toBe("https://github.com/example/coding/pull/1")
    // One pull request on a branch of the run. It holds the fix, and not the
    // commit that the sandbox made after the card.
    expect(repo.pulls.map((pull) => pull.title)).toEqual([prInput.title])
    const head = repo.git(["rev-parse", `refs/heads/${repo.pulls[0]?.head}`])
    expect(repo.pulls[0]?.head).toStartWith("agent/coding-fixture/")
    expect(repo.git(["show", `${head}:src/sum.ts`])).toBe(fixed.trim())
    expect(repo.git(["ls-tree", "--name-only", head])).not.toContain("LATER.md")
    // pr.open has its start and result record in the ledger (33).
    expect(await getToolCall(db, runId, PR_CALL)).toMatchObject({
      state: "done",
      isError: false,
    })
    // The built-in calls of `claude` and the subagent are in the transcript,
    // with the SDK name of each tool.
    const events = await readEventsAfter(db, runId, 0)
    const called = new Set(
      events.flatMap((event) =>
        event.type === "tool.input" ? [event.toolName] : [],
      ),
    )
    for (const name of ["Edit", "Bash", "Agent", PR_TOOL]) {
      expect(called).toContain(name)
    }
  }, 30_000)
})
