// The PR update of a chat (interactive session 5.8), with no model and no
// container: Postgres, the workspaces of the service, the fake sandbox with
// its commands run on this machine, real git in the mirror, and a local bare
// repository as "GitHub".
//
// The bug it catches: "a run opened its pull request and then failed, and the
// retry from the failed step opens a second pull request, pushes to a branch
// of its own, or cannot read the work that the first run pushed". The unit
// tests prove each step alone (platform/repo/pull-request.test.ts,
// platform/tools/pr.test.ts). This one joins the copy of the GitHub record,
// the pin of the pushed commit, the card and the update.

import { afterAll, beforeAll, expect, test } from "bun:test"
import { generateKeyPairSync } from "node:crypto"
import { mkdirSync, realpathSync, writeFileSync } from "node:fs"
import { cp, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { beginToolCall } from "@/platform/db/ledger"
import { migrate } from "@/platform/db/migrate"
import { createDb, type Db } from "@/platform/db/pool"
import { createRun, type NewRun, type RunRecord } from "@/platform/db/runs"
import { getWorkspace } from "@/platform/db/workspaces"
import { createGitHubClient } from "@/platform/github/app"
import { loadRegistry } from "@/platform/registry"
import { createMirrors, type Mirrors } from "@/platform/repo/mirror"
import { copySourceOf } from "@/platform/runs/chain"
import { createWorkspaces, type Workspaces } from "@/platform/runs/workspace"
import { createFakeSandbox, type CommandStatus } from "@/platform/sandbox"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"
import { memoryStore } from "@/platform/tools/kv"
import { createPrOpenTool } from "@/platform/tools/pr"
import { makeBareRepository } from "@/tests/live/sandbox-harness"
import { startFakeGitHub, type FakeGitHub } from "@/tests/support/fake-github"
import { addGitRoutes, type GitGitHub } from "@/tests/support/git-github"

import type { Agent, ToolContext } from "@/platform/define"

const REPOSITORY = "example/coding"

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
let github: FakeGitHub
let remote: GitGitHub
let mirrors: Mirrors
let workspaces: Workspaces
let agent: Agent

const dirOf = (runId: string) => join(root, "sandboxes", runId)

function git(cwd: string, ...args: string[]): string {
  const result = Bun.spawnSync(["git", ...args], { cwd, env: gitEnv })
  if (!result.success) {
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`)
  }
  return result.stdout.toString().trim()
}

// The fake sandbox, whose commands and files are in a folder of the run on
// this machine in place of /work. A copy of a volume copies the folder.
function hostSandbox() {
  const fake = createFakeSandbox()
  const calls = new Map<string, CommandStatus>()
  const here = (runId: string, text: string) =>
    text.replaceAll("/work/", `${dirOf(runId)}/`)
  return {
    ...fake,
    async create(runId: string, spec: Parameters<typeof fake.create>[1]) {
      mkdirSync(dirOf(runId), { recursive: true })
      await fake.create(runId, spec)
    },
    async copyVolume(from: string, to: string, image: string) {
      await fake.copyVolume(from, to, image)
      await cp(dirOf(from), dirOf(to), { recursive: true })
    },
    async exec(runId: string, callId: string, command: string) {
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
    status: async (runId: string, callId: string) =>
      calls.get(`${runId}/${callId}`) ?? { state: "none" as const },
    async readFile(runId: string, path: string) {
      const file = Bun.file(here(runId, path))
      return (await file.exists()) ? await file.bytes() : undefined
    },
    async writeFile(runId: string, path: string, bytes: Uint8Array) {
      await Bun.write(here(runId, path), bytes)
    },
  }
}

beforeAll(async () => {
  postgres = await startPostgres()
  await migrate(postgres.url)
  db = createDb(postgres.url)
  root = realpathSync(await mkdtemp(join(tmpdir(), "pr-update-")))
  const bare = makeBareRepository(root, { "README.md": "# Coding\n" })
  github = startFakeGitHub({ installed: [REPOSITORY] })
  remote = addGitRoutes(github, bare, REPOSITORY)
  const registry = await loadRegistry(
    join(import.meta.dir, "fixtures/workspace-agents"),
    { GITHUB_APP_ID: "1", GITHUB_APP_PRIVATE_KEY: "set" },
  )
  agent = registry.getAgent("coding-fixture")!
  mirrors = createMirrors({ dir: join(root, "mirrors"), remoteUrl: () => bare })
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 })
  workspaces = createWorkspaces({
    db,
    sandbox: hostSandbox(),
    // No command here reaches the network.
    egress: {
      start: async (runId) => ({ socketDir: join(root, runId) }),
      stop: async () => {},
      remove: async () => {},
      log: async () => [],
      list: async () => [],
    },
    mirrors,
    github: createGitHubClient(
      { appId: 1, privateKey },
      { apiUrl: github.url },
    ),
    now: () => new Date(),
    log: () => undefined,
    keepDays: 7,
  })
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await github?.stop()
  await db?.close()
  await postgres?.stop()
  await rm(root, { recursive: true, force: true })
})

const newRun = (more: Partial<NewRun> = {}): Promise<RunRecord> =>
  createRun(db, {
    agentId: agent.id,
    trigger: { kind: "manual" },
    title: "Coding task",
    pool: "plan",
    ...more,
  })

// A commit of the agent in the workspace of the run.
function commit(runId: string, path: string, text: string) {
  const work = join(dirOf(runId), "repo")
  writeFileSync(join(work, path), text)
  git(work, "add", path)
  git(work, "commit", "--quiet", "-m", `Add ${path}`)
}

// One call of pr.open that the owner approves: the card, then the handler.
async function prOpen(
  run: RunRecord,
  sandbox: ToolContext["sandbox"],
  toolUseId: string,
  title: string,
) {
  const input = { title, body: "" }
  await beginToolCall(db, {
    runId: run.id,
    toolUseId,
    toolName: "pr.open",
    effect: "write",
    input,
  })
  const tool = createPrOpenTool()
  const context: ToolContext = {
    run: { id: run.id },
    agent: { id: agent.id },
    toolCall: { id: toolUseId, attempt: 1 },
    store: memoryStore(),
    sandbox,
  } as ToolContext
  const card = await tool.approval!(input, context)
  const result = await tool.handler(input, {
    ...context,
    approvedCall: {
      toolUseId,
      input,
      commit: card.commit!,
      target: card.target!,
    },
  })
  return { card, result }
}

// Bug: a run opens its pull request and then fails, and its retry from the
// failed step opens a second pull request or pushes to another branch.
test("a run that opened its pull request and then failed, retried from the failed step, pushes to the same pull request", async () => {
  const first = await newRun()
  const before = await workspaces.open(first, agent)
  commit(first.id, "one.txt", "one\n")
  const opened = await prOpen(first, before!.sandbox, "toolu_first", "Add one")
  expect(opened.card.target).toMatchObject({ mode: "create" })
  expect(remote.pulls).toHaveLength(1)
  const branch = remote.pulls[0]!.head
  const pushed = remote.git(["rev-parse", `refs/heads/${branch}`])
  expect(await getWorkspace(db, first.id)).toMatchObject({
    branch,
    pullRequest: 1,
    branchHead: pushed,
    pushedCommit: opened.card.commit,
  })
  // The run fails after its pull request.

  const retry = await newRun({
    trigger: { kind: "retry", detail: { from: "step" } },
    retryOf: first.id,
  })
  // The copy source of the executor: the failed run.
  const copyFrom = copySourceOf(retry)!
  expect(copyFrom).toBe(first.id)
  const after = await workspaces.open(retry, agent, { copyFrom })
  // The sweeper forgets the refs of the failed run, and git drops what no
  // ref names. The retry pinned its own refs of the base and the pushed
  // commit.
  await mirrors.forget(
    async (ids) => new Set(ids.filter((id) => id !== first.id)),
  )
  git(
    join(root, "mirrors", "example", "coding.git"),
    "gc",
    "--quiet",
    "--prune=now",
  )
  // The agent of the retry squashes its work into one commit on the base,
  // so its commits no longer hold the pushed commit, and only the pin keeps
  // it for the diff of the card.
  const base = (await getWorkspace(db, first.id))!.baseCommit!
  git(join(dirOf(retry.id), "repo"), "reset", "--quiet", "--soft", base)
  commit(retry.id, "two.txt", "two\n")
  const updated = await prOpen(retry, after!.sandbox, "toolu_retry", "Add two")

  expect(updated.card.target).toMatchObject({
    mode: "update",
    branch,
    branchHead: pushed,
    pullRequest: 1,
  })
  // The card shows only the work after the pushed commit.
  expect(updated.card.body).toContain("`two.txt`")
  expect(updated.card.body).not.toContain("`one.txt`")
  expect(updated.result).toEqual({
    url: "https://github.com/example/coding/pull/1",
    action: "updated",
  })
  expect(remote.pulls).toHaveLength(1)
  const head = remote.git(["rev-parse", `refs/heads/${branch}`])
  expect(remote.git(["rev-parse", `${head}^`])).toBe(pushed)
  expect(remote.git(["ls-tree", "--name-only", head]).split("\n")).toEqual([
    "README.md",
    "one.txt",
    "two.txt",
  ])
  expect(await getWorkspace(db, retry.id)).toMatchObject({
    branch,
    pullRequest: 1,
    branchHead: head,
    pushedCommit: updated.card.commit,
  })
})
