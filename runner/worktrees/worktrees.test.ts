// The worktree place (runner issue 13) on a real runner core and a real git,
// in a temporary folder with a bare repository as `origin`. The threads run
// on the fake driver. The Claude driver runs on the fake SDK, to read the
// `cwd` and the `projectConfigRoot` that it passes. No test waits on time:
// each one waits on a state.
import {
  threadCreateSchema,
  WORKTREE_FAILED,
  type Command,
  type ResultEvent,
  type ThreadPlace,
  type WorktreeRequest,
} from "@jrnxf/agents/chat/protocol"
import { afterEach, describe, expect, test } from "bun:test"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"

import { startRunner, type Runner } from "../core/core"
import { claudePlaceOptions, makeClaudeDriver } from "../drivers/claude/driver"
import { fakeQuery, load } from "../drivers/claude/fake-query"
import {
  makeFakeDriver,
  stoppedResult,
  type FakeDriver,
  type FakeTurn,
} from "../drivers/fake"

import type { DriverSink, TurnOutcome } from "../queue/types"
import type { ProcessTable } from "../thread/process"

const processes: ProcessTable = {
  startedAt: async () => null,
  bootedAt: async () => 0,
  end: async () => {},
}

const cleanups: (() => Promise<void> | void)[] = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup()
})

/** Each turn stands still until a release. */
const holdTurn = (): FakeTurn => ({
  steps: [{ kind: "hold" }],
  result: { ...stoppedResult, status: "success", subtype: "success" },
})

/** Runs git in a folder, as the owner does, and gives its output. */
function git(cwd: string, ...args: string[]): string {
  const done = Bun.spawnSync(
    ["git", "-c", "user.name=t", "-c", "user.email=t@example.com", ...args],
    { cwd, stdin: "ignore" },
  )
  if (done.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")}: ${done.stderr.toString()}`)
  }
  return done.stdout.toString().trim()
}

type Repo = {
  /** The temporary folder of the test. */
  base: string
  origin: string
  /** The main checkout. */
  main: string
  /** The root of new worktrees. */
  root: string
}

/** A main checkout with one commit, pushed to a bare `origin`. */
function makeRepo(): Repo {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "runner-worktree-")))
  cleanups.push(() => rmSync(base, { recursive: true, force: true }))
  const origin = join(base, "origin.git")
  const main = join(base, "app")
  git(base, "init", "-q", "--bare", "-b", "main", origin)
  git(base, "init", "-q", "-b", "main", main)
  git(main, "remote", "add", "origin", origin)
  writeFileSync(join(main, "a.txt"), "a\n")
  mkdirSync(join(main, "web"))
  writeFileSync(join(main, "web", "b.txt"), "b\n")
  git(main, "add", "-A")
  git(main, "commit", "-q", "-m", "start")
  git(main, "push", "-q", "-u", "origin", "main")
  git(main, "remote", "set-head", "origin", "main")
  return { base, origin, main, root: join(base, "worktrees") }
}

type Setup = {
  runner: Runner
  drivers: Map<string, FakeDriver>
  places: Map<string, ThreadPlace>
}

function setup(repo: Repo): Setup {
  const folder = mkdtempSync(join(tmpdir(), "runner-worktree-store-"))
  cleanups.push(() => rmSync(folder, { recursive: true, force: true }))
  const s = { drivers: new Map(), places: new Map() } as Setup
  s.runner = startRunner({
    folder,
    processes,
    worktreeRoot: repo.root,
    keepAwake: { setTurns() {}, stop() {} },
    resumeCutTurn: () => true,
    makeDriver({ thread, sink, place }) {
      const fake = makeFakeDriver({ sink, script: holdTurn })
      s.drivers.set(thread, fake)
      s.places.set(thread, place)
      return fake
    },
  })
  cleanups.push(() => s.runner.stop())
  return s
}

async function waitFor(check: () => boolean, what: string) {
  const deadline = Date.now() + 5_000
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`Timed out: ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 2))
  }
}

function createCommand(
  s: Setup,
  place: ThreadPlace,
  worktree?: WorktreeRequest,
  text = "Fix the login bug",
): Extract<Command, { type: "thread.create" }> {
  return {
    id: crypto.randomUUID(),
    thread: crypto.randomUUID(),
    type: "thread.create",
    runner: s.runner.id,
    place,
    provider: "fake",
    model: "m",
    permissionMode: "default",
    message: { id: crypto.randomUUID(), text },
    ...(worktree === undefined ? {} : { worktree }),
  }
}

/** Creates a thread, and gives its id once the create is accepted. */
async function create(
  s: Setup,
  place: ThreadPlace,
  worktree?: WorktreeRequest,
  text?: string,
): Promise<string> {
  const command = createCommand(s, place, worktree, text)
  const receipt = await s.runner.command(command)
  expect(receipt).toMatchObject({ state: "accepted" })
  return command.thread
}

function placeOf(s: Setup, thread: string): ThreadPlace {
  const place = s.places.get(thread)
  if (place === undefined) throw new Error("The core made no driver.")
  return place
}

function folderOf(place: ThreadPlace): string {
  if (place.folder === undefined) throw new Error("The place has no folder.")
  return place.folder
}

/** The `result` events of a thread. */
function results(s: Setup, thread: string): ResultEvent[] {
  return (s.runner.log(thread) ?? []).flatMap((entry) =>
    entry.event.type === "result" ? [entry.event as ResultEvent] : [],
  )
}

/** A sink of the Claude driver that keeps only the end of each turn. */
function endSink(): { sink: DriverSink; ended: Promise<TurnOutcome> } {
  let end: (outcome: TurnOutcome) => void = () => {}
  const ended = new Promise<TurnOutcome>((resolve) => (end = resolve))
  const sink: DriverSink = {
    event() {},
    live() {},
    saved() {},
    ended: (_turn, outcome) => end(outcome),
    approval: () => Promise.reject(new Error("No approval in this test.")),
    question: () => Promise.reject(new Error("No question in this test.")),
    process() {},
    exited() {},
  }
  return { sink, ended }
}

describe("the worktree place", () => {
  // Bug: the session of a worktree read the hooks, the permissions and the
  // `.mcp.json` of the branch, which a pull request can change, not those of
  // the main checkout that the owner trusted. And git ran the hooks and the
  // file system monitor of the repository while it made the worktree.
  test("a worktree thread runs its hooks from the branch, not from the main checkout", async () => {
    const repo = makeRepo()
    const ran = join(repo.base, "ran")
    const script = `#!/bin/sh\necho ran >> "${ran}"\n`
    for (const hook of ["post-checkout", "reference-transaction"]) {
      writeFileSync(join(repo.main, ".git", "hooks", hook), script, {
        mode: 0o755,
      })
    }
    const monitor = join(repo.base, "monitor.sh")
    writeFileSync(monitor, script, { mode: 0o755 })
    git(repo.main, "config", "core.fsmonitor", monitor)
    const s = setup(repo)
    await s.runner.repositories.add(repo.main, true)

    const thread = await create(s, { folder: join(repo.main, "web") }, {})
    const place = placeOf(s, thread)
    const folder = folderOf(place)
    expect(place.branch).toMatch(/^agents\/fix-the-login-bug-[0-9a-f]{4}$/)
    expect(place.worktree).toEqual({
      main: repo.main,
      base: git(repo.main, "rev-parse", "origin/main"),
    })
    // A folder inside the repository maps to the same folder inside the
    // worktree, under the root, in one folder for the branch.
    const top = join(repo.root, "app", String(place.branch).slice(7))
    expect(folder).toBe(join(top, "web"))
    expect(git(folder, "symbolic-ref", "--short", "HEAD")).toBe(
      String(place.branch),
    )
    expect(git(repo.main, "symbolic-ref", "--short", "HEAD")).toBe("main")
    expect(existsSync(ran)).toBe(false)

    const fake = fakeQuery([{ messages: load("text") }])
    const { sink, ended } = endSink()
    const claude = makeClaudeDriver({
      sink,
      ...claudePlaceOptions(place, homedir()),
      options: () => ({}),
      query: fake.query,
      now: () => 0,
    })
    await claude.start("turn-1", { id: "d1", text: "Go." })
    await ended
    expect(fake.calls[0]?.options).toMatchObject({
      cwd: folder,
      projectConfigRoot: repo.main,
      settingSources: ["user", "project", "local"],
    })

    // A device cannot name the main checkout. A thread in the folder of the
    // worktree reads from the main checkout of the row, and a thread in
    // another folder reads from its own folder.
    const inside = await create(s, {
      folder: top,
      worktree: { main: repo.base },
    })
    expect(placeOf(s, inside).worktree).toEqual(place.worktree)
    const plain = await create(s, {
      folder: repo.main,
      worktree: { main: repo.base },
    })
    expect(placeOf(s, plain)).toEqual({ folder: repo.main })
    expect(claudePlaceOptions(placeOf(s, plain), homedir())).toEqual({
      cwd: repo.main,
      projectSettings: true,
    })
  })

  // Bug: a device made a worktree, and a session that loads project
  // settings, in a repository with no trust mark, or kept one running after
  // the owner took the mark of its main checkout back.
  test("a worktree of a repository that the owner never trusted starts", async () => {
    const repo = makeRepo()
    const s = setup(repo)

    const untrusted = createCommand(s, { folder: repo.main }, {})
    expect(await s.runner.command(untrusted)).toMatchObject({
      state: "refused",
      reason: { code: "folder_untrusted" },
    })

    const plain = join(repo.base, "plain")
    mkdirSync(plain)
    await s.runner.repositories.add(plain, true)
    for (const place of [{ folder: plain }, {}]) {
      expect(await s.runner.command(createCommand(s, place, {}))).toMatchObject(
        {
          state: "refused",
          reason: { code: "not_a_repository" },
        },
      )
    }

    // A worktree that the owner made and marked, of a main checkout with no
    // mark: the session would read the main checkout.
    const linked = join(repo.base, "linked")
    git(repo.main, "worktree", "add", "-q", "-b", "side", linked)
    await s.runner.repositories.add(linked, true)
    expect(
      await s.runner.command(createCommand(s, { folder: linked }, {})),
    ).toMatchObject({ state: "refused", reason: { code: "folder_untrusted" } })
    expect(existsSync(repo.root)).toBe(false)

    const marked = await s.runner.repositories.add(repo.main, true)
    const thread = await create(s, { folder: repo.main }, {})
    const folder = folderOf(placeOf(s, thread))
    expect(s.runner.repositories.trusted(folder)).toBe(folder)
    s.runner.repositories.trust(marked.id, false)
    expect(s.runner.repositories.trusted(folder)).toBeNull()
  })

  // Bug: a branch or a base from a device reached git as an option or as a
  // path, so `--upload-pack=...` ran a program, or `../..` put the worktree
  // outside the root.
  test("a branch name from a device passes an option to git", async () => {
    const repo = makeRepo()
    const s = setup(repo)
    await s.runner.repositories.add(repo.main, true)
    const bad = [
      "-b",
      "--upload-pack=touch",
      "../../escape",
      "a/../b",
      "a b",
      "a\nb",
      "/abs",
      ".hidden",
      "a/.b",
      "x.lock",
      "a@{1}",
      "é",
      "trail/",
    ]
    for (const name of bad) {
      for (const worktree of [{ branch: name }, { base: name }]) {
        const command = createCommand(s, { folder: repo.main }, worktree)
        expect(threadCreateSchema.safeParse(command).success).toBe(false)
        // A command of the runner core in process skips the schema.
        expect(await s.runner.command(command)).toMatchObject({
          state: "refused",
        })
      }
    }
    expect(existsSync(repo.root)).toBe(false)
    expect(git(repo.main, "branch", "--list").split("\n")).toEqual(["* main"])

    // A first line with no letters of a slug, or with a path in it.
    const thread = await create(s, { folder: repo.main }, {}, "../../ -x é")
    expect(placeOf(s, thread).branch).toMatch(/^agents\/x-e-[0-9a-f]{4}$/)
  })

  // Bug: two threads of one repository changed the same files, because
  // both ran in the main checkout.
  test("a thread with a worktree changes the files of the main checkout", async () => {
    const repo = makeRepo()
    const s = setup(repo)
    await s.runner.repositories.add(repo.main, true)

    // A thread with no worktree runs in the folder of its place, as before.
    const plain = await create(s, { folder: repo.main })
    expect(placeOf(s, plain)).toEqual({ folder: repo.main })

    const thread = await create(s, { folder: repo.main }, {})
    const folder = folderOf(placeOf(s, thread))
    const fake = s.drivers.get(thread)
    await fake?.held()
    // The agent edits a file and adds one in its worktree.
    writeFileSync(join(folder, "a.txt"), "changed\n")
    writeFileSync(join(folder, "new.txt"), "new\n")
    fake?.release()
    const summary = () => s.runner.threads().find((one) => one.id === thread)
    await waitFor(() => summary()?.worktree !== undefined, "the changes")
    expect(summary()?.worktree).toEqual({
      changed: 2,
      ahead: null,
      removed: false,
    })
    expect(git(repo.main, "status", "--porcelain")).toBe("")

    // A commit on a branch with an upstream counts as a commit to push.
    git(folder, "commit", "-q", "-am", "work")
    git(folder, "branch", "-q", "--set-upstream-to=origin/main")
    await s.runner.command({
      id: crypto.randomUUID(),
      thread,
      type: "message.send",
      draft: { id: crypto.randomUUID(), text: "More." },
      how: "auto",
    })
    await fake?.held()
    fake?.release()
    await waitFor(() => summary()?.worktree?.ahead === 1, "one to push")
    expect(summary()?.worktree).toEqual({
      changed: 1,
      ahead: 1,
      removed: false,
    })
  })

  // Bug: a thread with a worktree did not start when `origin` could not be
  // reached, though the owner had the default branch.
  test("a fetch that fails takes the local default branch", async () => {
    const repo = makeRepo()
    writeFileSync(join(repo.main, "local.txt"), "local\n")
    git(repo.main, "add", "-A")
    git(repo.main, "commit", "-q", "-m", "local")
    git(repo.main, "remote", "set-url", "origin", join(repo.base, "gone.git"))
    const s = setup(repo)
    await s.runner.repositories.add(repo.main, true)

    const thread = await create(s, { folder: repo.main }, {})
    const place = placeOf(s, thread)
    expect(place.worktree?.base).toBe(git(repo.main, "rev-parse", "main"))
    expect(existsSync(join(folderOf(place), "local.txt"))).toBe(true)
  })

  // Bug: a worktree that git could not make left the thread with no turn
  // and no word of why, or the runner took a folder or a symlink that was
  // there before as the worktree.
  test("a failed worktree ends the first turn, and a retry makes it", async () => {
    const repo = makeRepo()
    const s = setup(repo)
    await s.runner.repositories.add(repo.main, true)

    // The branch is checked out in the main checkout: git refuses.
    const thread = await create(s, { folder: repo.main }, { branch: "main" })
    await waitFor(() => results(s, thread).length === 1, "the result")
    const [failed] = results(s, thread)
    expect(failed).toMatchObject({ status: "error", subtype: WORKTREE_FAILED })
    expect(failed?.errors[0]).toContain("main")
    expect(s.drivers.get(thread)?.requests).toEqual([])
    expect(s.runner.state(thread)?.state).toBe("failed")

    git(repo.main, "switch", "-q", "-c", "other")
    const retry = await s.runner.command({
      id: crypto.randomUUID(),
      thread,
      type: "turn.retry",
    })
    expect(retry).toMatchObject({ state: "accepted" })
    const folder = folderOf(placeOf(s, thread))
    expect(git(folder, "symbolic-ref", "--short", "HEAD")).toBe("main")
    expect(s.drivers.get(thread)?.requests.map((r) => r.kind)).toEqual([
      "start",
    ])

    // A folder, a file or a symlink at the place of the worktree.
    const target = join(repo.base, "elsewhere")
    mkdirSync(target)
    mkdirSync(join(repo.root, "app"), { recursive: true })
    symlinkSync(target, join(repo.root, "app", "linked"))
    const linked = await create(s, { folder: repo.main }, { branch: "linked" })
    await waitFor(() => results(s, linked).length === 1, "the result")
    expect(results(s, linked)[0]?.errors[0]).toContain("exists")
    expect(readdirSync(target)).toEqual([])
  })
})
