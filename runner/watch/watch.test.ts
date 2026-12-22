// The tests of the watch of pull requests (thread-tools issue 04). Each one
// runs the real GitHub client on a fake `gh` program, and waits on a state.
import { afterEach, expect, test } from "bun:test"
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { startRunner, type Runner } from "../core/core"
import { makeFakeDriver, stoppedResult, type FakeDriver } from "../drivers/fake"
import { makeGithubClient } from "../github/client"
import { makeFakeGh, type FakeGh, type FakeGhState } from "../github/fake-gh"
import { openStore, type Store, type StoredPullRequest } from "../store/store"
import {
  closedToRead,
  MAX_CLOSED_READS,
  startWatch,
  type Watch,
  type WatchedThread,
} from "./watch"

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

type CoreOptions = {
  folder?: string
  /** Each turn stands still until its driver's `release()`. */
  hold?: boolean
  pace?: typeof PACE
}

function startCore(
  gh: FakeGh,
  options: CoreOptions = {},
): Runner & { drivers: FakeDriver[] } {
  const drivers: FakeDriver[] = []
  const runner = startRunner({
    folder: options.folder ?? join(tempFolder(), "store"),
    makeDriver: ({ sink }) => {
      const driver = makeFakeDriver({
        sink,
        script: () => ({
          steps: options.hold ? [{ kind: "hold" }] : [],
          result: done,
        }),
      })
      drivers.push(driver)
      return driver
    },
    processes: {
      startedAt: async () => null,
      bootedAt: async () => 0,
      end: async () => {},
    },
    keepAwake: { setTurns() {}, stop() {} },
    github: makeGithubClient({ gh: gh.path, env: gh.env }),
    watchPace: options.pace ?? PACE,
  })
  runners.push(runner)
  return Object.assign(runner, { drivers })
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

function send(thread: string, text: string): Command {
  return {
    id: crypto.randomUUID(),
    thread,
    type: "message.send",
    draft: { id: crypto.randomUUID(), text },
    how: "auto",
  }
}

function summaryOf(runner: Runner, thread: string) {
  return runner.threads().find((summary) => summary.id === thread)
}

/** The count of finds of a branch that the fake `gh` answered. */
function finds(gh: FakeGh) {
  return gh
    .calls()
    .filter((call) => call.args.some((arg) => arg.startsWith("branch="))).length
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
    { id: parent, place, archived: false, live: true, turns: 1, shown: true },
    {
      id: child,
      place,
      parent,
      archived: false,
      live: true,
      turns: 1,
      shown: true,
    },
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
    async mergeCancelled() {},
    changed() {},
    pace: PACE,
  })
  watches.push(watch)

  // Three looks of the branch after the parent's link: each look takes
  // each thread that may get a link by branch.
  await waitFor(() => linked.includes(parent), "the parent gets the link")
  const after = finds(gh)
  await waitFor(() => finds(gh) >= after + 3, "three more looks of the branch")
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
  const runner = startCore(gh, { folder: storeFolder })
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
    turns: 0,
    shown: true,
  }))
  const watch = startWatch({
    github: makeGithubClient({ gh: gh.path, env: gh.env, limitMs: 1_000 }),
    store,
    threads: () => threads,
    link: async () => false,
    async mergeCancelled() {},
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

test("two threads in one folder do not both get the pull request of its branch", async () => {
  // The owner started two threads in one folder: the runner makes no
  // worktree (spec section 6, item 3). Spec section 6, item 9: a link by
  // branch never shows one pull request in two threads.
  const folder = gitFolder("feat/x")
  const gh = makeFakeGh(tempFolder(), {
    auth: "signed_in",
    heads: { [`${REPOSITORY}:feat/x`]: [headOf(7)] },
    pulls: { [`${REPOSITORY}#7`]: openPull(7, "a1b2c3") },
  })
  // Both turns run, so both threads look at their branch at each pace.
  const runner = startCore(gh, { hold: true })
  const a = crypto.randomUUID()
  const b = crypto.randomUUID()
  await runner.command(create(a, { folder, repository: REPOSITORY }))
  await runner.command(create(b, { folder, repository: REPOSITORY }))
  const holders = () =>
    [a, b].filter(
      (thread) => (summaryOf(runner, thread)?.pullRequests ?? []).length > 0,
    )
  await waitFor(() => holders().length > 0, "one thread gets the link")
  const after = finds(gh)
  await waitFor(() => finds(gh) >= after + 4, "four more looks of the branch")
  expect(holders()).toHaveLength(1)
})

test("a link by branch leaves the last time of an idle thread", async () => {
  // The agent opens the pull request at the end of its turn, after the last
  // look of the turn. The watch links it once the thread is idle, and the
  // thread keeps its place in the sidebar.
  const folder = gitFolder("feat/y")
  const gh = makeFakeGh(tempFolder(), { auth: "signed_in" })
  const runner = startCore(gh, {
    hold: true,
    pace: { ...PACE, fast: 60_000 },
  })
  const thread = crypto.randomUUID()
  await runner.command(create(thread, { folder, repository: REPOSITORY }))
  await waitFor(() => finds(gh) > 0, "a look while the turn runs")
  gh.set({
    auth: "signed_in",
    heads: { [`${REPOSITORY}:feat/y`]: [headOf(8)] },
    pulls: { [`${REPOSITORY}#8`]: openPull(8, "c4d5e6") },
  })
  const [driver] = runner.drivers
  if (driver === undefined) throw new Error("The core made no driver.")
  driver.release()

  await waitFor(
    () => (summaryOf(runner, thread)?.pullRequests ?? []).length === 1,
    "the link after the turn",
  )
  const log = runner.log(thread) ?? []
  expect(log.at(-1)?.event.type).toBe("pr.link")
  const work = log.findLast((entry) => entry.event.type !== "pr.link")
  expect(summaryOf(runner, thread)?.lastAt).toBe(work?.at ?? null)
})

test("a pull request that opens again after a close reads open", async () => {
  // The agent closed #9, and opened it again in a later turn.
  const folder = gitFolder("feat/z")
  const closed = { ...openPull(9, "f00"), state: "CLOSED" }
  const gh = makeFakeGh(tempFolder(), {
    auth: "signed_in",
    heads: { [`${REPOSITORY}:feat/z`]: [headOf(9)] },
    pulls: { [`${REPOSITORY}#9`]: closed },
  })
  const runner = startCore(gh)
  const thread = crypto.randomUUID()
  await runner.command(create(thread, { folder, repository: REPOSITORY }))
  const stateOf = () => summaryOf(runner, thread)?.pullRequests?.[0]?.state
  await waitFor(() => stateOf() === "closed", "the read of the close")

  gh.set({
    auth: "signed_in",
    heads: { [`${REPOSITORY}:feat/z`]: [headOf(9)] },
    pulls: { [`${REPOSITORY}#9`]: openPull(9, "f00") },
  })
  const sent = await runner.command(send(thread, "Open it again."))
  expect(sent.state).toBe("accepted")
  await waitFor(() => stateOf() === "open", "the read after the reopen")
})

test("a pull request that the owner opens again on github.com reads open while the thread is idle", async () => {
  // No turn and no window: the owner opens #9 again on github.com. The
  // thread is idle, so only the slow read of a closed row can see it.
  const folder = gitFolder("feat/w")
  const closed = { ...openPull(9, "f00"), state: "CLOSED" }
  const gh = makeFakeGh(tempFolder(), {
    auth: "signed_in",
    heads: { [`${REPOSITORY}:feat/w`]: [headOf(9)] },
    pulls: { [`${REPOSITORY}#9`]: closed },
  })
  const runner = startCore(gh)
  const thread = crypto.randomUUID()
  await runner.command(create(thread, { folder, repository: REPOSITORY }))
  const stateOf = () => summaryOf(runner, thread)?.pullRequests?.[0]?.state
  await waitFor(() => stateOf() === "closed", "the read of the close")

  gh.set({
    auth: "signed_in",
    heads: { [`${REPOSITORY}:feat/w`]: [headOf(9)] },
    pulls: { [`${REPOSITORY}#9`]: openPull(9, "f00") },
  })
  await waitFor(() => stateOf() === "open", "the read after the reopen")
})

test("a find after a turn that fails once is tried again", async () => {
  // The agent ran `gh pr create` at the end of its turn. The one look after
  // the turn meets a network error (HTTP 502). The link must still come.
  const folder = gitFolder("feat/y")
  const fake = makeFakeGh(tempFolder(), { auth: "signed_in" })
  const wrap = tempFolder()
  const wrapped = join(wrap, "gh")
  const failOnce = join(wrap, "fail-once")
  writeFileSync(
    wrapped,
    `#!/bin/sh\ncase "$*" in *branch=*) if [ -f "${failOnce}" ]; then rm "${failOnce}"; echo "HTTP 502: Bad Gateway" >&2; exit 1; fi;; esac\nexec "${fake.path}" "$@"\n`,
  )
  chmodSync(wrapped, 0o755)
  const runner = startCore(
    { ...fake, path: wrapped },
    { hold: true, pace: { ...PACE, fast: 60_000 } },
  )
  const thread = crypto.randomUUID()
  await runner.command(create(thread, { folder, repository: REPOSITORY }))
  await waitFor(() => finds(fake) > 0, "a look while the turn runs")
  fake.set({
    auth: "signed_in",
    heads: { [`${REPOSITORY}:feat/y`]: [headOf(8)] },
    pulls: { [`${REPOSITORY}#8`]: openPull(8, "c4d5e6") },
  })
  writeFileSync(failOnce, "")
  const [driver] = runner.drivers
  if (driver === undefined) throw new Error("The core made no driver.")
  driver.release()
  await waitFor(
    () => (summaryOf(runner, thread)?.pullRequests ?? []).length === 1,
    "the link after a failed look",
  )
})

test("the slow reads of closed pull requests grow past the GitHub limit", () => {
  // Closed rows only grow. Each one read at the slow pace costs 12 points an
  // hour, so 400 of them would take most of the 5,000 points an hour.
  const rows: StoredPullRequest[] = Array.from({ length: 30 }, (_, i) => ({
    thread: i === 29 ? "archived" : `t-${i}`,
    repository: REPOSITORY,
    number: i,
    by: "open",
    linkedAt: i,
    readAt: 1,
    read: {
      title: `Fix ${i}`,
      url: `https://github.com/${REPOSITORY}/pull/${i}`,
      state: "closed",
      checks: [],
    },
    autoFix: false,
    tries: 0,
    approvedHead: null,
    mergeMark: false,
  }))

  const picked = closedToRead(rows, (thread) => thread !== "archived")

  expect(picked).toHaveLength(MAX_CLOSED_READS)
  // The newest links of live threads win.
  expect(picked.map((row) => row.number)).toEqual(
    Array.from({ length: 20 }, (_, i) => 28 - i),
  )
})

const mergeHead = "b".repeat(40)
async function linkedMerge(pace = { ...PACE, fast: 60_000, slow: 60_000 }) {
  const folder = join(tempFolder(), "store")
  const thread = crypto.randomUUID()
  const state = {
    auth: "signed_in" as const,
    heads: { [`${REPOSITORY}:feature`]: [headOf(7)] },
    pulls: { [`${REPOSITORY}#7`]: openPull(7, mergeHead) },
    autoError:
      "GraphQL: Auto merge is not allowed for this repository (enablePullRequestAutoMerge)",
    methods: ["merge", "rebase"],
  }
  const gh = makeFakeGh(tempFolder(), state)
  const runner = startCore(gh, { folder, pace })
  await runner.command(
    create(thread, { folder: gitFolder("feature"), repository: REPOSITORY }),
  )
  await waitFor(
    () => summaryOf(runner, thread)?.pullRequests?.[0]?.head === mergeHead,
    "linked pull request",
  )
  const command = {
    type: "pr.merge" as const,
    thread,
    id: crypto.randomUUID(),
    number: 7,
    repository: REPOSITORY,
    head: mergeHead,
    when: "green" as const,
  }
  const merges = () =>
    gh
      .calls()
      .filter((c) => c.args[1] === "merge")
      .map((c) => c.args)
  return { runner, folder, thread, gh, merges, command, state }
}

async function pendingMerge() {
  const linked = await linkedMerge(PACE)
  const { runner, thread, gh, merges, command, state } = linked
  expect((await runner.command(command)).state).toBe("accepted")
  expect(summaryOf(runner, thread)?.pullRequests?.[0]?.mergeWhenGreenBy).toBe(
    "runner",
  )
  const pass = () =>
    gh.set({
      ...state,
      pulls: {
        [`${REPOSITORY}#7`]: {
          ...openPull(7, mergeHead),
          mergeStateStatus: "CLEAN",
          commits: {
            nodes: [
              {
                commit: {
                  statusCheckRollup: {
                    state: "SUCCESS",
                    contexts: {
                      nodes: [
                        {
                          __typename: "StatusContext",
                          context: "test",
                          state: "SUCCESS",
                        },
                      ],
                    },
                  },
                },
              },
            ],
          },
        },
      },
    })
  expect(merges()).toHaveLength(1)
  expect(merges()[0]).toContain("--auto")
  return { ...linked, pass }
}

test("merge when green on a repository with auto-merge off does nothing", async () => {
  const { runner, thread, merges, pass, command } = await pendingMerge()
  expect(
    (await runner.command({ ...command, id: crypto.randomUUID(), number: 8 }))
      .state,
  ).toBe("refused")
  expect(
    (
      await runner.command({
        ...command,
        id: crypto.randomUUID(),
        head: "c".repeat(40),
      })
    ).state,
  ).toBe("refused")
  await runner.command(command)
  pass()
  await waitFor(() => merges().length > 1, "watch merges")
  expect(merges()[1]).toEqual(
    expect.arrayContaining([
      "7",
      "--merge",
      `--match-head-commit=${mergeHead}`,
    ]),
  )
  expect(merges()[1]).not.toContain("--auto")
  await waitFor(
    () =>
      summaryOf(runner, thread)?.pullRequests?.[0]?.mergeWhenGreen === false,
    "the mark clears",
  )
  expect(merges()).toHaveLength(2)
})

test("a restart forgets the runner's merge when green mark", async () => {
  const { runner, folder, thread, gh, pass, merges } = await pendingMerge()
  await runner.stop()
  pass()
  const next = startCore(gh, { folder })
  await waitFor(
    () =>
      summaryOf(next, thread)?.pullRequests?.[0]?.checks[0]?.state === "passed",
    "green after restart",
  )
  expect(summaryOf(next, thread)?.pullRequests?.[0]?.mergeWhenGreen).toBe(false)
  expect(merges()).toHaveLength(1)
})

test("GitHub auto-merge stays on for a new head after a runner restart", async () => {
  const { runner, folder, thread, gh, merges, command } = await linkedMerge()
  const auto = (head: string) =>
    gh.set({
      auth: "signed_in",
      pulls: {
        [`${REPOSITORY}#7`]: { ...openPull(7, head), autoMergeRequest: {} },
      },
    })
  gh.set({
    auth: "signed_in",
    pulls: { [`${REPOSITORY}#7`]: openPull(7, mergeHead) },
  })
  expect((await runner.command(command)).state).toBe("accepted")
  auto(mergeHead)
  await waitFor(
    () =>
      summaryOf(runner, thread)?.pullRequests?.[0]?.mergeWhenGreenBy ===
      "github",
    "GitHub auto-merge",
  )
  await runner.stop()
  expect(merges()).toHaveLength(1)
  auto("c".repeat(40))
  const next = startCore(gh, { folder })
  await waitFor(
    () =>
      next
        .log(thread)
        ?.some(({ event }) => event.type === "pr.merge.cancelled") ?? false,
    "merge cancellation in thread",
  )
  expect(merges()[1]).toContain("--disable-auto")
})

test("a stale card blocks a newly approved commit", async () => {
  const { runner, gh, state, command, merges } = await linkedMerge()
  const head = "c".repeat(40)
  gh.set({ ...state, pulls: { [`${REPOSITORY}#7`]: openPull(7, head) } })
  expect((await runner.command({ ...command, head, when: "now" })).state).toBe(
    "accepted",
  )
  expect(merges()[0]).toContain(`--match-head-commit=${head}`)
})

test("merge when green waits forever without checks", async () => {
  const { runner, thread, gh, state, command } = await linkedMerge()
  gh.set({
    ...state,
    pulls: {
      [`${REPOSITORY}#7`]: {
        ...openPull(7, mergeHead),
        commits: { nodes: [{ commit: { statusCheckRollup: null } }] },
      },
    },
  })
  const receipt = await runner.command(command)
  expect(receipt.state).toBe("refused")
  expect(summaryOf(runner, thread)?.pullRequests?.[0]?.mergeWhenGreen).toBe(
    false,
  )
})

test("taking back an idle merge sends a disable request to GitHub", async () => {
  const { runner, command, merges } = await linkedMerge()
  expect((await runner.command({ ...command, when: "off" })).state).toBe(
    "accepted",
  )
  expect(merges()).toEqual([])
})
