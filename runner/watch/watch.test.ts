// The tests of the watch of pull requests (thread-tools issue 04). Each one
// runs the real GitHub client on a fake `gh` program, and waits on a state.
import { afterEach, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { startRunner, type Runner } from "../core/core"
import { makeFakeDriver, stoppedResult } from "../drivers/fake"
import { makeGithubClient } from "../github/client"
import { makeFakeGh, type FakeGh, type FakeGhState } from "../github/fake-gh"
import { openStore, type Store } from "../store/store"
import { startWatch, type Watch, type WatchedThread } from "./watch"

import type {
  Command,
  ResultEvent,
  ThreadPlace,
} from "@jrnxf/agents/chat/protocol"

const REPOSITORY = "acme/widgets"

const folders: string[] = []
const runners: Runner[] = []
const watches: Watch[] = []
const stores: Store[] = []

afterEach(async () => {
  for (const watch of watches.splice(0)) watch.stop()
  await Promise.all(runners.splice(0).map((runner) => runner.stop()))
  for (const store of stores.splice(0)) store.close()
  for (const folder of folders.splice(0)) {
    rmSync(folder, { recursive: true, force: true })
  }
})

function tempFolder(): string {
  const folder = mkdtempSync(join(tmpdir(), "runner-watch-"))
  folders.push(folder)
  return folder
}

/** A git work tree on a branch, with no commit. */
function gitFolder(branch: string): string {
  const folder = join(tempFolder(), "work")
  mkdirSync(folder)
  const made = Bun.spawnSync(["git", "init", "-q", "-b", branch, folder])
  if (made.exitCode !== 0) throw new Error("git init failed.")
  return folder
}

/** The GitHub node of an open pull request with one running check. */
function openPull(number: number, head: string): Record<string, unknown> {
  return {
    title: `Change ${number}`,
    url: `https://github.com/${REPOSITORY}/pull/${number}`,
    state: "OPEN",
    isDraft: false,
    mergeStateStatus: "BLOCKED",
    reviewDecision: null,
    headRefOid: head,
    autoMergeRequest: null,
    commits: {
      nodes: [
        {
          commit: {
            statusCheckRollup: {
              contexts: {
                nodes: [
                  {
                    __typename: "CheckRun",
                    name: "check",
                    status: "IN_PROGRESS",
                    conclusion: null,
                    startedAt: "2026-12-21T10:00:00Z",
                    completedAt: null,
                  },
                ],
              },
            },
          },
        },
      ],
    },
  }
}

function headOf(number: number) {
  return {
    number,
    title: `Change ${number}`,
    url: `https://github.com/${REPOSITORY}/pull/${number}`,
    isCrossRepository: false,
  }
}

const PACE = { fast: 40, slow: 40, tick: 10, signIn: 60_000 }

async function waitFor(check: () => boolean, what: string) {
  const deadline = Date.now() + 5_000
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`Timed out: ${what}`)
    await Bun.sleep(5)
  }
}

const done: ResultEvent = {
  ...stoppedResult,
  status: "success",
  subtype: "success",
}

function startCore(gh: FakeGh, folder = join(tempFolder(), "store")): Runner {
  const runner = startRunner({
    folder,
    makeDriver: ({ sink }) =>
      makeFakeDriver({
        sink,
        script: () => ({
          steps: [],
          result: done,
        }),
      }),
    processes: {
      startedAt: async () => null,
      bootedAt: async () => 0,
      end: async () => {},
    },
    keepAwake: { setTurns() {}, stop() {} },
    github: makeGithubClient({ gh: gh.path, env: gh.env }),
    watchPace: PACE,
  })
  runners.push(runner)
  return runner
}

function create(thread: string, place: ThreadPlace): Command {
  return {
    id: crypto.randomUUID(),
    thread,
    type: "thread.create",
    runner: "mac-1",
    place,
    provider: "fake",
    model: "m",
    permissionMode: "default",
    message: { id: crypto.randomUUID(), text: "Ship it." },
  }
}

function summaryOf(runner: Runner, thread: string) {
  return runner.threads().find((summary) => summary.id === thread)
}

test("a thread whose branch has a pull request shows none in the summary", async () => {
  // The agent ran `gh pr create` in its shell: no tool linked it.
  const folder = gitFolder("feat/x")
  const gh = makeFakeGh(tempFolder(), {
    auth: "signed_in",
    heads: { [`${REPOSITORY}:feat/x`]: [headOf(7)] },
    pulls: { [`${REPOSITORY}#7`]: openPull(7, "a1b2c3") },
  })
  const runner = startCore(gh)
  const thread = crypto.randomUUID()
  const made = await runner.command(
    create(thread, { folder, repository: REPOSITORY }),
  )
  expect(made.state).toBe("accepted")

  await waitFor(
    () => summaryOf(runner, thread)?.pullRequests?.[0]?.head === "a1b2c3",
    "the summary shows the read of the pull request",
  )
  const [pr] = summaryOf(runner, thread)?.pullRequests ?? []
  expect(pr).toMatchObject({
    number: 7,
    repository: REPOSITORY,
    state: "open",
    merge: "blocked",
    checks: [{ name: "check", state: "running", endedAt: null }],
  })
  expect(runner.github()).toBe("signed_in")
  const links = (runner.log(thread) ?? []).filter(
    (entry) => entry.event.type === "pr.link",
  )
  expect(links.map((entry) => entry.event)).toEqual([
    {
      type: "pr.link",
      repository: REPOSITORY,
      number: 7,
      url: `https://github.com/${REPOSITORY}/pull/7`,
      title: "Change 7",
      by: "branch",
    },
  ])
})

/** A store with one thread row, and a pull request row when `number` is set. */
function storeWith(threads: { id: string; number?: number }[]): Store {
  const store = openStore({ folder: join(tempFolder(), "store") })
  stores.push(store)
  for (const { id, number } of threads) {
    const lane = store.lane(id)
    lane.append(undefined, { type: "thread.start" })
    lane.commit({
      create: { logId: crypto.randomUUID(), provider: "fake", place: {} },
      ...(number === undefined
        ? {}
        : {
            pullRequest: {
              repository: REPOSITORY,
              number,
              by: "open",
              read: { title: "", url: "", state: "open", checks: [] },
            },
          }),
    })
  }
  return store
}

test("a child thread gets the pull request of its parent's branch", async () => {
  // A child shares the folder and the branch of its parent (spec 6.9).
  const folder = gitFolder("feat/x")
  const gh = makeFakeGh(tempFolder(), {
    auth: "signed_in",
    heads: { [`${REPOSITORY}:feat/x`]: [headOf(7)] },
    pulls: { [`${REPOSITORY}#7`]: openPull(7, "a1b2c3") },
  })
  const parent = crypto.randomUUID()
  const child = crypto.randomUUID()
  const store = storeWith([{ id: parent }, { id: child }])
  const place = { folder, repository: REPOSITORY }
  const threads: WatchedThread[] = [
    { id: parent, place, archived: false, live: true, shown: true },
    { id: child, place, parent, archived: false, live: true, shown: true },
  ]
  const linked: string[] = []
  const watch = startWatch({
    github: makeGithubClient({ gh: gh.path, env: gh.env }),
    store,
    threads: () => threads,
    async link(thread) {
      linked.push(thread)
      return true
    },
    changed() {},
    pace: PACE,
  })
  watches.push(watch)

  // Three looks of the branch after the parent's link: each look takes
  // each thread that may get a link by branch.
  const finds = () =>
    gh
      .calls()
      .filter((call) => call.args.some((arg) => arg.startsWith("branch=")))
      .length
  await waitFor(() => linked.includes(parent), "the parent gets the link")
  const after = finds()
  await waitFor(() => finds() >= after + 3, "three more looks of the branch")
  expect(linked.filter((thread) => thread === child)).toEqual([])
})

test("a delete of a thread leaves its pull request rows", async () => {
  const folder = gitFolder("feat/x")
  const gh = makeFakeGh(tempFolder(), {
    auth: "signed_in",
    heads: { [`${REPOSITORY}:feat/x`]: [headOf(7)] },
    pulls: { [`${REPOSITORY}#7`]: openPull(7, "a1b2c3") },
  })
  const storeFolder = join(tempFolder(), "store")
  const runner = startCore(gh, storeFolder)
  const thread = crypto.randomUUID()
  await runner.command(create(thread, { folder, repository: REPOSITORY }))
  await waitFor(
    () => (summaryOf(runner, thread)?.pullRequests ?? []).length === 1,
    "the thread gets its pull request",
  )

  const deleted = await runner.command({
    id: crypto.randomUUID(),
    thread,
    type: "thread.delete",
  })
  expect(deleted.state).toBe("accepted")
  await runner.stop()
  runners.splice(runners.indexOf(runner), 1)

  const store = openStore({ folder: storeFolder })
  stores.push(store)
  expect(store.pullRequests(thread)).toEqual([])
})

test("a gh call that hangs stops the watch for every thread", async () => {
  // The read of #1 never answers. The read of #2, of another thread, goes
  // on, and the hung `gh` dies at the time limit.
  const state: FakeGhState = {
    auth: "signed_in",
    pulls: {
      [`${REPOSITORY}#1`]: openPull(1, "aaa"),
      [`${REPOSITORY}#2`]: openPull(2, "bbb"),
    },
    hang: [`${REPOSITORY}#1`],
  }
  const gh = makeFakeGh(tempFolder(), state)
  const a = crypto.randomUUID()
  const b = crypto.randomUUID()
  const store = storeWith([
    { id: a, number: 1 },
    { id: b, number: 2 },
  ])
  const threads: WatchedThread[] = [a, b].map((id) => ({
    id,
    place: {},
    archived: false,
    live: false,
    shown: true,
  }))
  const watch = startWatch({
    github: makeGithubClient({ gh: gh.path, env: gh.env, limitMs: 1_000 }),
    store,
    threads: () => threads,
    link: async () => false,
    changed() {},
    pace: PACE,
  })
  watches.push(watch)

  await waitFor(
    () => watch.pullRequests(b)?.[0]?.head === "bbb",
    "the pull request of the other thread is read",
  )
  const hung = gh
    .calls()
    .filter((call) => call.args.includes("number=1"))
    .map((call) => call.pid)
  expect(hung.length).toBeGreaterThan(0)
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0)
      return true
    } catch {
      return false
    }
  }
  await waitFor(() => !hung.some(alive), "the hung gh ends at the time limit")
  expect(watch.pullRequests(a)?.[0]?.head).toBeUndefined()
})
