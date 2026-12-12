import { afterEach, describe, expect, test } from "bun:test"
import { createHash, generateKeyPairSync } from "node:crypto"
import { realpathSync } from "node:fs"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  ReconcileError,
  ToolError,
  type GitHubRecord,
  type PullRequestTarget,
  type Received,
} from "../define"
import {
  createGitHubClient,
  type GitHubClient,
  type GitIdentity,
} from "../github/app"
import { createRunRepository, type GitHubRecords } from "./pull-request"
import { makeBareRepository } from "@/tests/live/sandbox-harness"
import {
  fakeAppSlug,
  fakeBotUserId,
  startFakeGitHub,
  type FakeGitHub,
} from "@/tests/support/fake-github"
import { addGitRoutes } from "@/tests/support/git-github"

import type { GitHubWrite } from "../db/github-writes"

const repository = "example/repo"
const branch = "agent/coder/issue-12-1"
const base = "b".repeat(40)
const content = new TextEncoder().encode("export const answer = 42\n")
const blob = createHash("sha1")
  .update(`blob ${content.length}\0`)
  .update(content)
  .digest("hex")
const commit = "c".repeat(40)

const work: Received = {
  base,
  head: "d".repeat(40),
  baseTree: "e".repeat(40),
  headTree: "f".repeat(40),
  files: [
    {
      path: "src/answer.ts",
      status: "added",
      mode: "100644",
      blob,
      added: 1,
      removed: 0,
    },
  ],
}

const call = { toolUseId: "toolu_1", attempt: 1 }

let github: FakeGitHub | undefined
let root: string | undefined
afterEach(async () => {
  await github?.stop()
  if (root !== undefined) await rm(root, { recursive: true, force: true })
  root = undefined
})

// The GitHub record of the workspace row and the write records, in memory.
function memoryRecords(start: GitHubRecord) {
  const record = { ...start }
  const writes: GitHubWrite[] = []
  const same = (a: GitHubWrite, b: { toolUseId: string; attempt: number }) =>
    a.toolUseId === b.toolUseId && a.attempt === b.attempt
  const records: GitHubRecords = {
    read: async () => ({ ...record }),
    writing: async (write) => {
      writes.push({ ...write, done: false })
    },
    write: async (key) => writes.find((write) => same(write, key)) ?? null,
    late: async (after) =>
      writes.findLast((write) => !write.done && write.afterOid === after) ??
      null,
    landed: async (landed, options) => {
      const write = writes.find((one) => same(one, landed))
      if (write !== undefined) write.done = true
      record.branchHead = landed.afterOid
      if (options?.keepPushedCommit !== true) {
        record.pushedCommit = landed.importCommit
      }
    },
    pullRequest: async (number) => {
      record.pullRequest = number
    },
  }
  return { records, record, writes }
}

const appKey = () =>
  generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey

// A GitHub where the branch exists already, on a commit with this tree and
// these parents.
function setup(
  existing: { tree: string; parents: string[] },
  options: { inherited?: boolean; owner?: GitIdentity } = {},
) {
  github = startFakeGitHub({ installed: [repository] })
  github.route(
    "git/blobs",
    () => Response.json({ sha: blob }, { status: 201 }),
    "POST",
  )
  github.route(
    "git/trees",
    () => Response.json({ sha: work.headTree }, { status: 201 }),
    "POST",
  )
  github.route(
    "git/commits",
    () => Response.json({ sha: commit }, { status: 201 }),
    "POST",
  )
  github.route(
    "git/refs",
    () =>
      Response.json({ message: "Reference already exists" }, { status: 422 }),
    "POST",
  )
  const head = "a".repeat(40)
  github.route("git/ref/heads/agent/coder/issue-12-1", () =>
    Response.json({ object: { sha: head } }),
  )
  github.route(`git/commits/${head}`, () =>
    Response.json({
      sha: head,
      tree: { sha: existing.tree },
      parents: existing.parents.map((sha) => ({ sha })),
    }),
  )
  github.route("", () => Response.json({ default_branch: "main" }))
  github.route("pulls", () => Response.json([]))
  github.route(
    "pulls",
    () =>
      Response.json(
        { number: 5, html_url: "https://github.com/example/repo/pull/5" },
        { status: 201 },
      ),
    "POST",
  )
  const client = createGitHubClient(
    { appId: 1, privateKey: appKey() },
    { apiUrl: github.url },
  )
  const { records, record, writes } = memoryRecords({
    repository,
    branch,
    pullRequest: null,
    branchHead: null,
    pushedCommit: null,
  })
  return {
    github,
    record,
    writes,
    repo: createRunRepository({
      github: client,
      mirrors: {
        receive: () => Promise.reject(new Error("not used")),
        imported: () => Promise.reject(new Error("not used")),
        changes: () => Promise.reject(new Error("not used")),
        blob: () => Promise.resolve(content),
        pin: () => Promise.reject(new Error("not used")),
      },
      records,
      renew: () => Promise.reject(new Error("not used")),
      agentId: "coder",
      name: repository,
      runId: "run-1",
      branch,
      baseCommit: base,
      ticket: options.inherited ? null : { issue: 12, attempt: 1 },
      inherited: options.inherited ?? false,
      ...(options.owner === undefined
        ? {}
        : {
            commitIdentity: {
              author: options.owner,
              committer: client.botUser,
            },
          }),
    }),
  }
}

describe("the branch of pr.open", () => {
  // Bug: pr.open moves a branch that exists, and the work of someone else on
  // it is gone.
  test("leaves a branch on another commit as it is, and opens no pull request", async () => {
    const { github, repo } = setup({
      tree: "0".repeat(40),
      parents: [base],
    })
    await expect(
      repo.openPullRequest(work, { title: "Add the answer", body: "" }, call),
    ).rejects.toBeInstanceOf(ToolError)

    const calls = github.requests
      .filter((request) => request.path.startsWith("/repos/"))
      .map(
        (request) =>
          `${request.method} ${request.path.replace("/repos/example/repo/", "")}`,
      )
    expect(
      calls.filter((call) => !call.startsWith("GET installation")),
    ).toEqual([
      "POST git/blobs",
      "POST git/trees",
      "POST git/commits",
      "POST git/refs",
      "GET git/ref/heads/agent/coder/issue-12-1",
      `GET git/commits/${"a".repeat(40)}`,
    ])
  })

  // Bug: a retry after a crash between the branch and the pull request fails
  // on its own branch, so the work never gets its pull request. GitHub dates
  // each commit, so the retry makes a commit with another id.
  test("takes a branch with the same tree and parent as its own, and opens the pull request", async () => {
    const { github, repo } = setup({ tree: work.headTree, parents: [base] })
    expect(
      await repo.openPullRequest(
        work,
        { title: "Add the answer", body: "Adds it." },
        call,
      ),
    ).toEqual({
      url: "https://github.com/example/repo/pull/5",
      action: "opened",
    })
    const pull = github.requests.find(
      (request) => request.method === "POST" && request.path.endsWith("/pulls"),
    )
    expect(JSON.parse(pull?.body ?? "{}")).toEqual({
      title: "Add the answer",
      body: "Closes #12\n\nAdds it.",
      head: branch,
      base: "main",
    })
  })

  // Bug: a commit lands on the new branch as its pull request opens, and the
  // call says that the pull request holds the approved work.
  test("fails when the branch changes as its pull request opens", async () => {
    const { github, repo, record } = setup({
      tree: "0".repeat(40),
      parents: [],
    })
    github.route(
      "git/refs",
      () => Response.json({ ref: `refs/heads/${branch}` }, { status: 201 }),
      "POST",
    )
    await expect(
      repo.openPullRequest(work, { title: "Add the answer", body: "" }, call),
    ).rejects.toThrow(
      "The pull request #5 opened, but the branch has a commit that this chat did not make. Tell the owner.",
    )
    expect(record).toMatchObject({ branchHead: commit, pullRequest: 5 })
  })
})

// Bug: the create of the branch meets a create of an earlier call with other
// work, whose answer was lost, and the call returns the pull request without
// the work on its card.
test("lands the late create of an earlier call with other work, and asks for a new call", async () => {
  const { github, repo, record, writes } = setup({
    tree: "0".repeat(40),
    parents: [base],
  })
  const earlier = "e".repeat(40)
  writes.push({
    toolUseId: "toolu_0",
    attempt: 1,
    runId: "run-1",
    repository,
    branch,
    importCommit: earlier,
    beforeOid: null,
    afterOid: "a".repeat(40),
    done: false,
  })
  await expect(
    repo.openPullRequest(
      work,
      { title: "Add the answer", body: "Adds it." },
      call,
    ),
  ).rejects.toThrow(
    "An earlier pr.open of this chat landed late. Call pr.open again.",
  )
  expect(record).toMatchObject({
    branchHead: "a".repeat(40),
    pushedCommit: earlier,
    pullRequest: null,
  })
  expect(
    github.requests.some(
      ({ method, path }) => method === "POST" && path.endsWith("/pulls"),
    ),
  ).toBe(false)
})

// Bug (interactive session 5.8): a follow-up of a chat whose pull request
// opened before migration 0048 has no record of its head, and moves a branch
// that no record covers.
test("a run that took its branch from its chat, with no record of the head, writes nothing and says why", async () => {
  const { github, repo } = setup(
    { tree: "0".repeat(40), parents: ["9".repeat(40)] },
    { inherited: true },
  )
  await expect(
    repo.openPullRequest(work, { title: "Add the answer", body: "" }, call),
  ).rejects.toThrow(
    "The pull request of this chat opened before the service could update it. Start a new run for more changes.",
  )
  expect(
    github.requests.filter(
      ({ method, path }) =>
        method === "POST" && /\/(git\/refs|pulls)$|graphql/.test(path),
    ).length,
  ).toBe(1)
})

describe("a stop during the GitHub writes of pr.open", () => {
  // Bug: a deploy stops the run between the branch and the pull request,
  // and the branch stays on GitHub with no pull request (M4 6.7).
  test("writes nothing when it comes first, and opens the pull request when it comes after the branch", async () => {
    const { github, repo } = setup({ tree: work.headTree, parents: [base] })
    const text = { title: "Add the answer", body: "" }
    const writes = () =>
      github.requests.filter(
        (request) =>
          request.method === "POST" && request.path.startsWith("/repos/"),
      ).length

    await expect(
      repo.openPullRequest(work, text, call, AbortSignal.abort()),
    ).rejects.toThrow()
    expect(writes()).toBe(0)

    const stop = new AbortController()
    github.route(
      "git/refs",
      () => {
        stop.abort()
        return Response.json({}, { status: 201 })
      },
      "POST",
    )
    github.route(`git/ref/heads/${branch}`, () =>
      Response.json({ object: { sha: commit } }),
    )
    expect(await repo.openPullRequest(work, text, call, stop.signal)).toEqual({
      url: "https://github.com/example/repo/pull/5",
      action: "opened",
    })
  })
})

describe("the commit of pr.open", () => {
  // Bug: an agent under prompt injection sets the name and the email of the
  // owner in its commit, and the pull request shows the owner as its author.
  test("names no author and no committer, so GitHub writes the App", async () => {
    const { github, repo } = setup({ tree: work.headTree, parents: [base] })
    await repo.openPullRequest(
      work,
      { title: "Add the answer", body: "" },
      call,
    )
    const made = github.requests.find(
      (request) =>
        request.method === "POST" && request.path.endsWith("/git/commits"),
    )
    expect(JSON.parse(made?.body ?? "{}")).toEqual({
      message: "Add the answer",
      tree: work.headTree,
      parents: [base],
    })
  })

  // Bug: the commit names the owner as author and no committer, so GitHub
  // writes the owner as committer too, and the App is gone from the commit.
  test("with an owner identity, names the owner as author and the bot user of the App as committer", async () => {
    const owner = { name: "Example Owner", email: "owner@example.com" }
    const { github, repo } = setup(
      { tree: work.headTree, parents: [base] },
      { owner },
    )
    await repo.openPullRequest(
      work,
      { title: "Add the answer", body: "" },
      call,
    )
    const made = github.requests.find(
      (request) =>
        request.method === "POST" && request.path.endsWith("/git/commits"),
    )
    const bot = `${fakeAppSlug}[bot]`
    expect(JSON.parse(made?.body ?? "{}")).toEqual({
      message: "Add the answer",
      tree: work.headTree,
      parents: [base],
      author: owner,
      committer: {
        name: bot,
        email: `${fakeBotUserId}+${bot}@users.noreply.github.com`,
      },
    })
  })
})

describe("a refusal of GitHub in pr.open", () => {
  // Bug: GitHub refuses the change (a workflow file with no Workflows
  // permission), and the model gets an internal error with no reason, so it
  // cannot tell the owner why no pull request opened.
  test("reaches the model as a tool error with the message of GitHub", async () => {
    const { github, repo } = setup({ tree: work.headTree, parents: [base] })
    const reason =
      "refusing to allow a GitHub App to create or update workflow `.github/workflows/ci.yml` without `workflows` permission"
    const echoedToken = "fake-installation-token-1"
    github.route(
      "git/trees",
      () =>
        Response.json(
          {
            message: reason,
            errors: [{ message: `Denied credential ${echoedToken}` }],
          },
          { status: 403 },
        ),
      "POST",
    )
    const error = await repo
      .openPullRequest(work, { title: "Add the answer", body: "" }, call)
      .catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(ToolError)
    expect((error as Error).message).toContain(reason)
    expect((error as Error).message).not.toContain(echoedToken)
  })
})

test("reports why GitHub refused to create a branch when no branch exists", async () => {
  const { github, repo } = setup({ tree: work.headTree, parents: [base] })
  github.route(
    "git/refs",
    () =>
      Response.json(
        { message: "Repository rules rejected the branch" },
        { status: 422 },
      ),
    "POST",
  )
  github.route(
    "git/ref/heads/agent/coder/issue-12-1",
    () => new Response(null, { status: 404 }),
  )

  await expect(
    repo.openPullRequest(work, { title: "Add the answer", body: "" }, call),
  ).rejects.toThrow("Repository rules rejected the branch")
})

test("returns the run's earlier pull request when it has already closed", async () => {
  const { github, repo } = setup({ tree: work.headTree, parents: [base] })
  github.route("pulls", ({ query }) =>
    Response.json(
      query.get("state") === "all"
        ? [
            {
              number: 4,
              state: "closed",
              html_url: "https://github.com/example/repo/pull/4",
            },
          ]
        : [],
    ),
  )

  expect(
    await repo.openPullRequest(
      work,
      { title: "Add the answer", body: "" },
      call,
    ),
  ).toEqual({ url: "https://github.com/example/repo/pull/4" })
  expect(
    github.requests.some(
      ({ method, path }) => method === "POST" && path.endsWith("/pulls"),
    ),
  ).toBe(false)
})

// Bug: a crash cuts a create call after its write record, on a branch that
// holds other work and an old pull request, and the recovery reports that
// pull request as the result of the call.
test("the recovery of a create call takes no pull request of a branch with other work", async () => {
  const { github, repo, writes } = setup(
    { tree: "0".repeat(40), parents: [base] },
    { inherited: true },
  )
  github.route("pulls", () =>
    Response.json([
      {
        number: 4,
        state: "open",
        html_url: "https://github.com/example/repo/pull/4",
      },
    ]),
  )
  writes.push({
    ...call,
    runId: "run-1",
    repository,
    branch,
    importCommit: work.head,
    beforeOid: null,
    afterOid: commit,
    done: false,
  })
  // Not a ReconcileError: the owner decides on a rerun, and the handler
  // tells the same work from other work.
  const result = await repo.reconcile(call).catch((error: unknown) => error)
  expect(result).toBeInstanceOf(Error)
  expect(result).not.toBeInstanceOf(ReconcileError)
})

// A chat whose first call opened the pull request #1 from its branch: the
// branch holds one commit of the service on `main`, and the workspace row
// records it (interactive session 5.8). The follow-up adds `two.txt`.
async function updateSetup(
  wrap: (client: GitHubClient) => Partial<GitHubClient> = () => ({}),
) {
  root = realpathSync(await mkdtemp(join(tmpdir(), "pr-update-")))
  const bare = makeBareRepository(root, { "README.md": "# Repo\n" })
  github = startFakeGitHub({ installed: [repository] })
  const remote = addGitRoutes(github, bare, repository)
  const git = remote.git
  const author = {
    GIT_AUTHOR_NAME: "Owner",
    GIT_AUTHOR_EMAIL: "owner@example.com",
    GIT_COMMITTER_NAME: "Owner",
    GIT_COMMITTER_EMAIL: "owner@example.com",
  }
  const texts = new Map<string, string>()
  // A tree with one more file than the tree of `parent`.
  const treeWith = (parent: string, path: string, text: string) => {
    const sha = git(["hash-object", "-w", "--stdin"], text)
    texts.set(sha, text)
    const entries = git(["ls-tree", parent]).split("\n")
    const tree = git(
      ["mktree"],
      `${[...entries, `100644 blob ${sha}\t${path}`].join("\n")}\n`,
    )
    return { blob: sha, tree }
  }
  const commitOn = (parent: string, path: string) =>
    git(
      [
        "commit-tree",
        treeWith(parent, path, `${path}\n`).tree,
        "-p",
        parent,
        "-m",
        path,
      ],
      undefined,
      author,
    )
  const ref = `refs/heads/${branch}`
  const head = () => git(["rev-parse", ref])
  const main = git(["rev-parse", "refs/heads/main"])
  const first = commitOn(main, "one.txt")
  git(["update-ref", ref, first])
  remote.pulls.push({
    title: "Add one",
    body: "",
    head: branch,
    base: "main",
    state: "open",
  })
  const recorded = {
    repository,
    branch,
    pullRequest: 1,
    branchHead: first,
    pushedCommit: "a".repeat(40),
  }
  const { records, record, writes } = memoryRecords(recorded)
  // The branches that the chat left after its pull request merged or closed.
  const renewed: string[] = []
  const newBase = "e".repeat(40)
  const added = treeWith(first, "two.txt", "two\n")
  const followUp: Received = {
    base: recorded.pushedCommit,
    head: "d".repeat(40),
    baseTree: git(["rev-parse", `${first}^{tree}`]),
    headTree: added.tree,
    files: [
      {
        path: "two.txt",
        status: "added",
        mode: "100644",
        blob: added.blob,
        added: 1,
        removed: 0,
      },
    ],
  }
  const client = createGitHubClient(
    { appId: 1, privateKey: appKey() },
    { apiUrl: github.url },
  )
  const repo = createRunRepository({
    github: { ...client, ...wrap(client) },
    mirrors: {
      receive: () => Promise.reject(new Error("not used")),
      imported: () => Promise.reject(new Error("not used")),
      changes: () => Promise.reject(new Error("not used")),
      blob: async (_name, sha) => new TextEncoder().encode(texts.get(sha)),
      // The mirror holds no import of an earlier run in these tests.
      pin: () =>
        Promise.reject(new Error("cannot update ref: nonexistent object")),
    },
    records,
    renew: async (from) => {
      renewed.push(from)
      return {
        branch: `${branch}-2`,
        baseCommit: newBase,
        ref: "refs/agents/base",
      }
    },
    agentId: "coder",
    name: repository,
    runId: "run-2",
    branch,
    baseCommit: main,
    ticket: null,
    inherited: true,
  })
  const target: PullRequestTarget = {
    mode: "update",
    repository,
    branch,
    branchHead: first,
    pullRequest: 1,
  }
  const text = { title: "Add two", body: "The follow-up." }
  const update = (
    key = call,
    change: { target?: Partial<PullRequestTarget>; work?: Received } = {},
  ) =>
    repo.updatePullRequest(change.work ?? followUp, text, key, {
      ...target,
      ...change.target,
    })
  // The writes on GitHub: objects, refs, pull requests and moves.
  const writesOnGitHub = () =>
    github!.requests.filter(
      ({ method, path }) =>
        method === "POST" && !path.endsWith("/access_tokens"),
    ).length
  return {
    git,
    remote,
    repo,
    renewed,
    newBase,
    record,
    writes,
    first,
    main,
    ref,
    head,
    commitOn,
    followUp,
    update,
    writesOnGitHub,
  }
}

describe("the update of the pull request of a chat", () => {
  // Bug: a follow-up overwrites a commit that the owner pushed to the pull
  // request, or adds a commit to a pull request that merged.
  test("writes nothing when the branch has a commit that this chat did not make, or when its pull request is merged or closed", async () => {
    const chat = await updateSetup()
    const owner = chat.commitOn(chat.first, "owner.txt")
    chat.git(["update-ref", chat.ref, owner])
    await expect(chat.update()).rejects.toThrow(
      "The branch has a commit that this chat did not make. Tell the owner.",
    )
    expect(chat.head()).toBe(owner)

    chat.git(["update-ref", chat.ref, chat.first])
    chat.remote.pulls[0]!.state = "merged"
    // The chat moves to a new base, and the model rebases the work after the
    // pushed commit onto it.
    await expect(chat.update()).rejects.toThrow(
      `git rebase --onto ${chat.newBase} ${"a".repeat(40)}`,
    )
    expect(chat.renewed).toEqual([branch])
    expect(chat.head()).toBe(chat.first)
    expect(chat.writesOnGitHub()).toBe(0)
    expect(chat.writes).toEqual([])
  })

  // Bug: the branch moves between the read of its head and the move, and the
  // update throws that commit away (the GitHub write guarantee, 4.2).
  test("GitHub refuses the move when the branch went back to an earlier commit after the read", async () => {
    const chat = await updateSetup((client) => ({
      moveBranch: async (repo, move) => {
        chat.git(["update-ref", chat.ref, chat.main])
        return client.moveBranch(repo, move)
      },
    }))
    await expect(chat.update()).rejects.toThrow(
      "now holds a commit that this chat did not make",
    )
    expect(chat.head()).toBe(chat.main)
    expect(chat.record.branchHead).toBe(chat.first)
    expect(chat.writes.map(({ done }) => done)).toEqual([false])
  })

  // Bug: the pull request closes between its check and the move, and the
  // call tells the model that the update is in an open pull request.
  test("a pull request that closes before the move gets the commit, and the call says so", async () => {
    const chat = await updateSetup((client) => ({
      moveBranch: async (repo, move) => {
        chat.remote.pulls[0]!.state = "closed"
        return client.moveBranch(repo, move)
      },
    }))
    expect(await chat.update()).toEqual({
      url: "https://github.com/example/repo/pull/1",
      note: "The commit is on the branch, but the pull request #1 is closed. Nothing merged.",
    })
    // One commit on the recorded head, with the title and the body.
    const head = chat.head()
    expect(chat.git(["rev-parse", `${head}^`])).toBe(chat.first)
    expect(chat.git(["log", "-1", "--format=%B", head])).toBe(
      "Add two\n\nThe follow-up.",
    )
    expect(chat.record).toMatchObject({
      branchHead: head,
      pushedCommit: "d".repeat(40),
    })
    expect(chat.remote.pulls).toHaveLength(1)
  })

  // Bug: the read of the pull request after the move fails, and the call
  // tells the model that an update failed whose commit is on the branch.
  test("a failed read of the pull request after the move still returns the pull request", async () => {
    let moved = false
    const chat = await updateSetup((client) => ({
      moveBranch: async (repo, move) => {
        const result = await client.moveBranch(repo, move)
        moved = true
        return result
      },
      request: (repo, path, init) =>
        moved && path === "pulls/1"
          ? Promise.resolve(new Response("{}", { status: 404 }))
          : client.request(repo, path, init),
    }))
    expect(await chat.update()).toEqual({
      url: "https://github.com/example/repo/pull/1",
      action: "updated",
      note: "The commit is on the branch. The service could not read the state of the pull request #1 after the move.",
    })
    expect(chat.record.branchHead).toBe(chat.head())
  })

  // Bug: the pull request closes while the service writes the objects of
  // the commit, one request for each file, and the branch still moves.
  test("a pull request that closes during the commit objects gets no move", async () => {
    const chat = await updateSetup((client) => ({
      create: async (repo, path, body) => {
        if (path === "git/blobs") chat.remote.pulls[0]!.state = "closed"
        return client.create(repo, path, body)
      },
    }))
    await expect(chat.update()).rejects.toThrow(
      `The pull request #1 is closed, so nothing was written to GitHub.`,
    )
    expect(chat.renewed).toEqual([branch])
    expect(chat.head()).toBe(chat.first)
    expect(chat.writes).toEqual([])
  })

  // Bug: GitHub reports the merge of the pull request with the new commit,
  // and the call tells the model that nothing merged.
  test("a pull request that merges with the commit after the move says so", async () => {
    let moved = false
    const chat = await updateSetup((client) => ({
      moveBranch: async (repo, move) => {
        const result = await client.moveBranch(repo, move)
        moved = true
        return result
      },
      request: (repo, path, init) =>
        moved && path === "pulls/1"
          ? Promise.resolve(
              Response.json({
                number: 1,
                html_url: "https://github.com/example/repo/pull/1",
                state: "closed",
                merged: true,
                head: { ref: branch, sha: chat.head() },
              }),
            )
          : client.request(repo, path, init),
    }))
    expect(await chat.update()).toEqual({
      url: "https://github.com/example/repo/pull/1",
      note: "The pull request #1 merged with this commit.",
    })
  })
})

// A chat whose branch holds its commit, with no pull request: a cut came
// after the branch of the create mode and before the pull request.
describe("the update of a chat with no pull request", () => {
  const noPull = async (wrap?: Parameters<typeof updateSetup>[0]) => {
    const chat = await updateSetup(wrap)
    chat.remote.pulls.length = 0
    chat.record.pullRequest = null
    return chat
  }

  // Bug: another commit lands on the branch during the commit objects, and
  // the service opens a pull request with it before its guarded move fails.
  test("opens no pull request when the branch changes before the move", async () => {
    const chat = await noPull((client) => ({
      create: async (repo, path, body) => {
        if (path === "git/blobs") {
          chat.git(["update-ref", chat.ref, chat.commitOn(chat.first, "x.txt")])
        }
        return client.create(repo, path, body)
      },
    }))
    await expect(
      chat.update(call, { target: { pullRequest: null } }),
    ).rejects.toThrow("now holds a commit that this chat did not make")
    expect(chat.remote.pulls).toEqual([])
    expect(chat.record.branchHead).toBe(chat.first)
  })

  // Bug: the pull request opens on a commit that lands on the branch just
  // before it, and the call says that all went well.
  test.each([
    ["with no new work", true],
    ["after the move of new work", false],
  ])(
    "fails when the branch changes as the pull request opens, %s",
    async (_, empty) => {
      const chat = await noPull((client) => ({
        create: async (repo, path, body) => {
          if (path === "pulls") {
            chat.git([
              "update-ref",
              chat.ref,
              chat.commitOn(chat.head(), "x.txt"),
            ])
          }
          return client.create(repo, path, body)
        },
      }))
      const work = empty
        ? { ...chat.followUp, headTree: chat.followUp.baseTree, files: [] }
        : chat.followUp
      await expect(
        chat.update(call, { target: { pullRequest: null }, work }),
      ).rejects.toThrow(
        "The pull request #1 opened, but the branch has a commit that this chat did not make. Tell the owner.",
      )
      expect(chat.record).toMatchObject({ pullRequest: 1 })
    },
  )

  // Bug: a crash lost the number of the pull request of the chat, which
  // then closed, and the next update opens a second pull request.
  test("finds the closed pull request of the branch, and opens no second one", async () => {
    const chat = await updateSetup()
    chat.record.pullRequest = null
    chat.remote.pulls[0]!.state = "closed"
    await expect(
      chat.update(call, { target: { pullRequest: null } }),
    ).rejects.toThrow(
      `The pull request #1 is closed, so nothing was written to GitHub.`,
    )
    expect(chat.remote.pulls).toHaveLength(1)
    expect(chat.record).toMatchObject({ pullRequest: 1 })
    expect(chat.head()).toBe(chat.first)
  })
})

describe("the recovery of an update after a crash", () => {
  // Bug: a deploy during an update pushes the work two times, or loses it.
  test("ends at one exact head after a kill at each write", async () => {
    const chat = await updateSetup()
    const moved = chat.commitOn(chat.first, "two.txt")
    chat.writes.push({
      ...call,
      runId: "run-2",
      repository,
      branch,
      importCommit: "d".repeat(40),
      beforeOid: chat.first,
      afterOid: moved,
      done: false,
    })
    // A kill after the write record, before the move: the owner gets a
    // rerun card, so the error is not a ReconcileError.
    const before = await chat.repo
      .reconcile(call)
      .catch((error: unknown) => error)
    expect(before).toBeInstanceOf(Error)
    expect(before).not.toBeInstanceOf(ReconcileError)
    expect(chat.head()).toBe(chat.first)

    // A kill after the move, before its record: the call took effect.
    chat.git(["update-ref", chat.ref, moved])
    const url = { url: "https://github.com/example/repo/pull/1" }
    expect(await chat.repo.reconcile(call)).toEqual(url)
    expect(chat.record.branchHead).toBe(moved)
    // A kill after the record.
    expect(await chat.repo.reconcile(call)).toEqual(url)

    // A head that no write of the call names.
    const other = chat.commitOn(moved, "owner.txt")
    chat.git(["update-ref", chat.ref, other])
    const next = { toolUseId: "toolu_2", attempt: 1 }
    chat.writes.push({
      ...chat.writes[0]!,
      ...next,
      beforeOid: moved,
      afterOid: chat.commitOn(moved, "three.txt"),
      done: false,
    })
    await expect(chat.repo.reconcile(next)).rejects.toBeInstanceOf(
      ReconcileError,
    )
    expect(chat.head()).toBe(other)
  })

  // Bug: GitHub moves the branch and its answer is lost, and the call takes
  // the new head for a commit of someone else.
  test("a lost answer of a move that happened ends with the move recorded", async () => {
    const chat = await updateSetup((client) => ({
      moveBranch: async (repo, move) => {
        await client.moveBranch(repo, move)
        throw new Error("The connection closed.")
      },
    }))
    expect(await chat.update()).toEqual({
      url: "https://github.com/example/repo/pull/1",
      action: "updated",
    })
    const landed = chat.head()
    expect(chat.git(["rev-parse", `${landed}^`])).toBe(chat.first)
    expect(chat.record.branchHead).toBe(landed)
  })

  // Bug: a move lands after its lost answer, and the next call moves the
  // branch again or stops the chat for good.
  test("a move that lands after its lost answer is finished by the next call, which moves nothing", async () => {
    const chat = await updateSetup(() => ({
      moveBranch: () => Promise.reject(new Error("The connection closed.")),
    }))
    await expect(chat.update()).rejects.toThrow(
      "was lost, and the branch did not move. Call pr.open again.",
    )
    expect(chat.head()).toBe(chat.first)
    const after = chat.writes[0]!.afterOid
    chat.git(["update-ref", chat.ref, after])
    const writes = chat.writesOnGitHub()
    await expect(
      chat.update({ toolUseId: "toolu_2", attempt: 1 }),
    ).rejects.toThrow(
      "An earlier update of this chat landed late. Call pr.open again.",
    )
    expect(chat.head()).toBe(after)
    expect(chat.record.branchHead).toBe(after)
    expect(chat.writes.map(({ done }) => done)).toEqual([true])
    expect(chat.writesOnGitHub()).toBe(writes)
  })

  // Bug: a move of an earlier run lands late, after the sweeper dropped the
  // refs of that run and git pruned its import, and every later call of the
  // chat fails on the pin of that import. Or the next call diffs from the
  // older pushed commit and adds a commit with no change.
  test("a late move of an earlier run lands when the mirror lost its import", async () => {
    const chat = await updateSetup()
    // The late move holds the work of the follow-up.
    const late = chat.git(
      ["commit-tree", chat.followUp.headTree, "-p", chat.first, "-m", "Two"],
      undefined,
      {
        GIT_AUTHOR_NAME: "App",
        GIT_AUTHOR_EMAIL: "app@example.com",
        GIT_COMMITTER_NAME: "App",
        GIT_COMMITTER_EMAIL: "app@example.com",
      },
    )
    chat.writes.push({
      toolUseId: "toolu_0",
      attempt: 1,
      runId: "run-1",
      repository,
      branch,
      importCommit: "e".repeat(40),
      beforeOid: chat.first,
      afterOid: late,
      done: false,
    })
    chat.git(["update-ref", chat.ref, late])
    await expect(chat.update()).rejects.toThrow(
      "An earlier update of this chat landed late. Call pr.open again.",
    )
    // The next call diffs from the pushed commit that the run pinned.
    expect(chat.record).toMatchObject({
      branchHead: late,
      pushedCommit: "a".repeat(40),
    })
    expect(chat.writes.map(({ done }) => done)).toEqual([true])

    // That diff lists two.txt, which the branch holds already.
    expect(
      await chat.update(
        { toolUseId: "toolu_2", attempt: 1 },
        { target: { branchHead: late } },
      ),
    ).toEqual({ url: "https://github.com/example/repo/pull/1" })
    expect(chat.head()).toBe(late)
    expect(chat.writes).toHaveLength(1)

    // The agent takes two.txt back out. The diff from the pushed commit is
    // empty, but the branch still holds two.txt.
    const back = {
      ...chat.followUp,
      headTree: chat.followUp.baseTree,
      files: [],
    }
    expect(
      await chat.update(
        { toolUseId: "toolu_3", attempt: 1 },
        { target: { branchHead: late }, work: back },
      ),
    ).toEqual({
      url: "https://github.com/example/repo/pull/1",
      action: "updated",
    })
    const head = chat.head()
    expect(chat.git(["rev-parse", `${head}^`])).toBe(late)
    expect(chat.git(["rev-parse", `${head}^{tree}`])).toBe(back.headTree)
    expect(chat.record.branchHead).toBe(head)
  })
})
