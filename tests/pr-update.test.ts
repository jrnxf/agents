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

import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test"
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

// Each test runs many git commands. A test takes about 1s alone, and it
// passed 5s and failed in bun preflight, where the unit tests share the CPU
// with the browser tests. The timeout stays in this file.
setDefaultTimeout(20_000)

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

// The error of a call of pr.open that fails, or null.
const failure = (call: Promise<unknown>) =>
  call.then(
    () => null,
    (error: Error) => error,
  )

// The owner merges the pull request with one squash commit on main, or
// closes it after main moved on. Returns the new head of main.
function endPullRequest(index: number, how: "merged" | "closed"): string {
  const pull = remote.pulls[index]!
  const main = remote.git(["rev-parse", "refs/heads/main"])
  const tree =
    how === "merged"
      ? remote.git(["rev-parse", `refs/heads/${pull.head}^{tree}`])
      : remote.git(["rev-parse", "refs/heads/main^{tree}"])
  const merge = remote.git(
    ["commit-tree", tree, "-p", main, "-m", `The ${how} pull request`],
    undefined,
    gitEnv,
  )
  remote.git(["update-ref", "refs/heads/main", merge])
  pull.state = how
  return merge
}

// The writes of the service on GitHub so far.
const githubWrites = () =>
  github.requests.filter(
    ({ method, path }) => method === "POST" && !path.endsWith("/access_tokens"),
  ).length

// The rebase that the failed call asks for, run in the workspace.
function rebase(runId: string, message: string): [string, string] {
  const found = /git rebase --onto ([0-9a-f]{40}) ([0-9a-f]{40})/.exec(message)
  if (found === null) throw new Error(`No rebase command in: ${message}`)
  const [, onto = "", upstream = ""] = found
  git(join(dirOf(runId), "repo"), "rebase", "--quiet", "--onto", onto, upstream)
  return [onto, upstream]
}

// The paths that a commit on GitHub changes against its parent.
const changedPaths = (commit: string) =>
  remote
    .git(["diff", "--name-only", `${commit}^`, commit])
    .split("\n")
    .filter(Boolean)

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

// Bug: "a chat is dead after its pull request merges": each later pr.open of
// the chat fails, and the chat can write nothing more to GitHub.
test("a chat whose pull request merged rebases its new work and opens a second pull request on a new branch", async () => {
  const run = await newRun()
  const open = await workspaces.open(run, agent)
  const sandbox = open!.sandbox
  commit(run.id, "one.txt", "one\n")
  const first = await prOpen(run, sandbox, "toolu_merge_1", "Add one")
  const pulls = remote.pulls.length
  const branch = remote.pulls[pulls - 1]!.head
  const pushed = first.card.commit!
  const main = endPullRequest(pulls - 1, "merged")
  commit(run.id, "two.txt", "two\n")
  const writes = githubWrites()

  const failed = await failure(prOpen(run, sandbox, "toolu_merge_2", "Add two"))
  expect(failed?.name).toBe("ToolError")
  // Nothing on GitHub: no object, no branch, no pull request.
  expect(githubWrites()).toBe(writes)
  expect(remote.pulls).toHaveLength(pulls)
  // The new work goes onto the merge, from the commit that merged.
  expect(rebase(run.id, failed!.message)).toEqual([main, pushed])

  const second = await prOpen(run, sandbox, "toolu_merge_3", "Add two")
  expect(second.card.target).toMatchObject({
    mode: "create",
    branch: `${branch}-2`,
    branchHead: null,
    pullRequest: null,
  })
  expect(second.result).toMatchObject({ action: "opened" })
  expect(remote.pulls).toHaveLength(pulls + 1)
  expect(remote.pulls[pulls]!.head).toBe(`${branch}-2`)
  const head = remote.git(["rev-parse", `refs/heads/${branch}-2`])
  expect(remote.git(["rev-parse", `${head}^`])).toBe(main)
  expect(changedPaths(head)).toEqual(["two.txt"])
})

// Bug: "a new pull request repeats work that was closed, or loses it": after
// a close with no merge, the new pull request must carry all the work again.
test("a chat whose pull request closed with no merge opens a second pull request with all its work", async () => {
  const run = await newRun()
  const open = await workspaces.open(run, agent)
  const sandbox = open!.sandbox
  const base = (await getWorkspace(db, run.id))!.baseCommit!
  commit(run.id, "three.txt", "three\n")
  await prOpen(run, sandbox, "toolu_close_1", "Add three")
  const pulls = remote.pulls.length
  const main = endPullRequest(pulls - 1, "closed")
  commit(run.id, "four.txt", "four\n")
  const writes = githubWrites()

  const failed = await failure(
    prOpen(run, sandbox, "toolu_close_2", "Add four"),
  )
  expect(failed?.name).toBe("ToolError")
  expect(githubWrites()).toBe(writes)
  // All the work goes onto the new head of main, from the old base.
  expect(rebase(run.id, failed!.message)).toEqual([main, base])

  await prOpen(run, sandbox, "toolu_close_3", "Add three and four")
  expect(remote.pulls).toHaveLength(pulls + 1)
  const head = remote.git([
    "rev-parse",
    `refs/heads/${remote.pulls[pulls]!.head}`,
  ])
  expect(remote.git(["rev-parse", `${head}^`])).toBe(main)
  expect(changedPaths(head)).toEqual(["four.txt", "three.txt"])
})

// Bug: "the chat loses the card of its first pull request": the move to a
// new branch changes the row of the run that opened the first one.
test("a follow-up that opens a second pull request leaves the first one on the row of its run", async () => {
  const first = await newRun()
  const before = await workspaces.open(first, agent)
  commit(first.id, "five.txt", "five\n")
  await prOpen(first, before!.sandbox, "toolu_card_1", "Add five")
  const number = remote.pulls.length
  const row = await getWorkspace(db, first.id)
  const main = endPullRequest(number - 1, "merged")

  const followUp = await newRun({
    trigger: { kind: "followup" },
    continues: first.id,
  })
  const after = await workspaces.open(followUp, agent, { copyFrom: first.id })
  commit(followUp.id, "six.txt", "six\n")
  const failed = await failure(
    prOpen(followUp, after!.sandbox, "toolu_card_2", "Add six"),
  )
  rebase(followUp.id, failed!.message)
  await prOpen(followUp, after!.sandbox, "toolu_card_3", "Add six")

  expect(remote.pulls).toHaveLength(number + 1)
  expect(await getWorkspace(db, first.id)).toEqual(row)
  expect(row).toMatchObject({ pullRequest: number })
  expect(await getWorkspace(db, followUp.id)).toMatchObject({
    branch: `agent/${agent.id}/${followUp.number}`,
    baseCommit: main,
    pullRequest: number + 1,
  })
})

// Bug: "a ticket run opens a second pull request": the ticket loop counts
// one pull request for each attempt.
test("a ticket run whose pull request merged still opens no second one", async () => {
  const run = await newRun({ ticket: { issue: 7, attempt: 1 } })
  const open = await workspaces.open(run, agent)
  const sandbox = open!.sandbox
  commit(run.id, "seven.txt", "seven\n")
  await prOpen(run, sandbox, "toolu_ticket_1", "Add seven")
  const pulls = remote.pulls.length
  endPullRequest(pulls - 1, "merged")
  const row = await getWorkspace(db, run.id)
  commit(run.id, "eight.txt", "eight\n")

  const failed = await failure(
    prOpen(run, sandbox, "toolu_ticket_2", "Add eight"),
  )
  expect(failed?.message).toContain("exists on GitHub already")
  expect(remote.pulls).toHaveLength(pulls)
  expect(await getWorkspace(db, run.id)).toEqual(row)
})
