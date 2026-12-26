// The tests of the worktree place (runner issue 13, runner spec 5.12). Each
// test runs the core on a real git, in a temp folder, with a bare
// repository as `origin`, and waits on a state, not on time.
import { REFUSAL, WORKTREE_FAILED } from "@jrnxf/tiller/chat/protocol"
import { afterEach, expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { basename, join } from "node:path"

import { startRunner, type Runner } from "../core/core"
import { claudeThreadOptions, makeClaudeDriver } from "../drivers/claude/driver"
import { fakeQuery, load } from "../drivers/claude/fake-query"
import { claudePlace } from "../drivers/claude/thread-home"
import {
  makeFakeDriver,
  stoppedResult,
  type FakeDriver,
  type FakeTurn,
} from "../drivers/fake"
import { makeTokenRegistry } from "../mcp/registry"
import { startToolServer } from "../mcp/server"
import { markableTempdir } from "../repositories/markable-temp"
import { threadTools } from "../tools/index"

import type {
  Command,
  ResultEvent,
  ThreadSummary,
} from "@jrnxf/tiller/chat/protocol"

import type { Driver } from "../queue/types"

const cleanups: (() => void | Promise<void>)[] = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup()
})

/** A new folder, at its real path (the temp folder of macOS is a link). */
function tempFolder(prefix: string): string {
  const folder = realpathSync(mkdtempSync(join(markableTempdir(), prefix)))
  cleanups.push(() => rmSync(folder, { recursive: true, force: true }))
  return folder
}

/** Runs git in `folder`, and gives its trimmed stdout. */
function sh(folder: string, ...args: string[]): string {
  const done = spawnSync("git", args, {
    cwd: folder,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.com",
      GIT_CONFIG_GLOBAL: "/dev/null",
    },
  })
  if (done.status !== 0) {
    throw new Error(`git ${args.join(" ")}: ${done.stderr}`)
  }
  return done.stdout.trim()
}

/** Commits a file, and gives the commit. */
function commit(folder: string, file: string, text: string): string {
  writeFileSync(join(folder, file), text)
  sh(folder, "add", file)
  sh(folder, "commit", "--quiet", "-m", `Add ${file}`)
  return sh(folder, "rev-parse", "HEAD")
}

/** A main checkout on `main`, with a bare repository as its `origin`. */
function repository(): { main: string; origin: string } {
  const folder = tempFolder("worktree-repo-")
  const origin = join(folder, "origin.git")
  const main = join(folder, "app")
  mkdirSync(main)
  sh(folder, "init", "--quiet", "--bare", "--initial-branch=main", origin)
  sh(main, "init", "--quiet", "--initial-branch=main")
  commit(main, "README.md", "app\n")
  sh(main, "remote", "add", "origin", origin)
  sh(main, "push", "--quiet", "-u", "origin", "main")
  sh(main, "remote", "set-head", "origin", "main")
  return { main, origin }
}

const done: ResultEvent = {
  ...stoppedResult,
  status: "success",
  subtype: "success",
}

type Harness = {
  core: Runner
  root: string
  /** Each fake driver, by thread. */
  drivers: Map<string, FakeDriver>
  /** The tool token of each thread. */
  tokens: Map<string, string>
  toolUrl: string
}

/**
 * The core, with its worktrees under a temp root, and a tool server. `make`
 * makes the driver of a thread: by default the fake driver, whose turn runs
 * `onTurn` with the folder of the place, then ends.
 */
function harness(
  options: {
    make?: (
      input: Parameters<Parameters<typeof startRunner>[0]["makeDriver"]>[0],
    ) => Driver
    onTurn?: (folder: string | undefined, text: string) => void
    hold?: boolean
  } = {},
): Harness {
  const folder = tempFolder("worktree-store-")
  const root = tempFolder("worktree-root-")
  const registry = makeTokenRegistry()
  const server = startToolServer({ registry, tools: threadTools, log() {} })
  const drivers = new Map<string, FakeDriver>()
  const tokens = new Map<string, string>()
  const core = startRunner({
    folder,
    worktreeRoot: root,
    keepAwake: { setTurns() {}, stop() {} },
    makeDriver: (input) => {
      tokens.set(input.thread, server.access(input.thread).token)
      if (options.make !== undefined) return options.make(input)
      const fake = makeFakeDriver({
        sink: input.sink,
        script: ({ text }): FakeTurn => {
          options.onTurn?.(input.place.folder, text)
          return {
            steps: options.hold === true ? [{ kind: "hold" }] : [],
            result: done,
          }
        },
      })
      drivers.set(input.thread, fake)
      return fake
    },
  })
  server.bind(core)
  cleanups.push(async () => {
    await server.stop()
    await core.stop()
  })
  return { core, root, drivers, tokens, toolUrl: server.url }
}

function create(
  h: Harness,
  folder: string,
  more: Record<string, unknown> = {},
): Command & { thread: string } {
  return {
    id: crypto.randomUUID(),
    thread: crypto.randomUUID(),
    type: "thread.create",
    runner: h.core.id,
    place: { folder },
    provider: "fake",
    model: "m",
    permissionMode: "default",
    message: { id: crypto.randomUUID(), text: "Fix the login" },
    worktree: {},
    ...more,
  } as Command & { thread: string }
}

async function until(check: () => boolean, what: string) {
  const deadline = performance.now() + 15_000
  while (!check()) {
    if (performance.now() > deadline) throw new Error(`Timed out: ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

function summary(h: Harness, thread: string): ThreadSummary | undefined {
  return h.core.threads().find((one) => one.id === thread)
}

/** The results of the turns of a thread, in order. */
function results(h: Harness, thread: string): ResultEvent[] {
  return (h.core.log(thread) ?? []).flatMap((entry) =>
    entry.event.type === "result" ? [entry.event as ResultEvent] : [],
  )
}

/** The folder of the place of a thread, as `thread.start` holds it. */
function placeOf(h: Harness, thread: string): string {
  const folder = summary(h, thread)?.place.folder
  if (folder === undefined) throw new Error("The thread has no folder.")
  return folder
}

test("a worktree thread runs its hooks from the branch, not from the main checkout", async () => {
  const { main, origin } = repository()
  // A commit that only `origin` holds: the base comes from the fetch.
  const other = tempFolder("worktree-other-")
  sh(other, "clone", "--quiet", origin, "app")
  const fetched = commit(join(other, "app"), "CHANGELOG.md", "one\n")
  sh(join(other, "app"), "push", "--quiet", "origin", "main")
  // Claude Code runs in the worktree, and takes its hooks, permissions and
  // `.mcp.json` from the main checkout that the owner trusted, never from
  // the branch that the agent writes.
  const sdk = fakeQuery([{ messages: load("text") }])
  const data = tempFolder("worktree-data-")
  const h = harness({
    make: ({ sink, settings, place, thread, trusted }) =>
      makeClaudeDriver({
        sink,
        ...claudePlace(place, data, thread),
        projectSettings: trusted,
        dataFolder: data,
        options: () => claudeThreadOptions(settings()),
        query: sdk.query,
      }),
  })
  await h.core.repositories.add(main, true)
  const command = create(h, main, {
    provider: "claude",
    model: "claude-opus-5-5",
  })
  expect((await h.core.command(command)).state).toBe("accepted")
  await until(() => results(h, command.thread).length === 1, "the turn ends")

  const folder = placeOf(h, command.thread)
  expect(folder.startsWith(join(h.root, basename(main)))).toBe(true)
  expect(sdk.calls[0]?.options.cwd).toBe(folder)
  expect(sdk.calls[0]?.options.projectConfigRoot).toBe(main)
  expect(sh(folder, "branch", "--show-current")).toMatch(
    /^agents\/fix-the-login-[0-9a-f]{4}$/,
  )
  expect(sh(folder, "rev-parse", "HEAD")).toBe(fetched)
  expect(sh(main, "branch", "--show-current")).toBe("main")
})

test("a worktree of a repository that the owner never trusted starts", async () => {
  const { main } = repository()
  const h = harness()
  const refused = await h.core.command(create(h, main))
  expect(refused).toMatchObject({
    state: "refused",
    reason: { code: REFUSAL.folderUntrusted },
  })
  // A trusted folder in no repository has no worktree to make.
  const plain = tempFolder("worktree-plain-")
  await h.core.repositories.add(plain, true)
  expect(await h.core.command(create(h, plain))).toMatchObject({
    state: "refused",
    reason: { code: REFUSAL.notARepository },
  })
  expect(sh(main, "worktree", "list", "--porcelain")).not.toContain(h.root)
})

test("a thread with a worktree changes the files of the main checkout", async () => {
  const { main } = repository()
  // The fetch fails, so the base is the local default branch.
  sh(main, "remote", "set-url", "origin", join(main, "gone.git"))
  const local = commit(main, "LOCAL.md", "only here\n")
  const h = harness({
    onTurn: (folder) => {
      if (folder !== undefined) writeFileSync(join(folder, "login.ts"), "x\n")
    },
  })
  await h.core.repositories.add(main, true)
  // A file in place of the folder of the worktrees of the repository: the
  // first make fails.
  const blocker = join(h.root, basename(main))
  writeFileSync(blocker, "")
  const command = create(h, main)
  expect((await h.core.command(command)).state).toBe("accepted")
  await until(() => results(h, command.thread).length === 1, "the turn ends")
  expect(results(h, command.thread)[0]).toMatchObject({
    status: "error",
    subtype: WORKTREE_FAILED,
  })

  rmSync(blocker)
  const retry = await h.core.command({
    id: crypto.randomUUID(),
    thread: command.thread,
    type: "turn.retry",
  } as Command)
  expect(retry.state).toBe("accepted")
  await until(() => results(h, command.thread).length === 2, "the retry ends")
  expect(results(h, command.thread)[1]?.subtype).toBe("success")

  const folder = placeOf(h, command.thread)
  expect(readFileSync(join(folder, "login.ts"), "utf8")).toBe("x\n")
  expect(sh(folder, "rev-parse", "HEAD")).toBe(local)
  expect(existsSync(join(main, "login.ts"))).toBe(false)
  expect(sh(main, "status", "--porcelain")).toBe("")
  await until(
    () => summary(h, command.thread)?.worktree?.changed === 1,
    "the summary counts the change",
  )
  expect(summary(h, command.thread)?.worktree).toEqual({
    changed: 1,
    ahead: null,
    removed: false,
  })
})

test("a child worktree misses the work of its parent", async () => {
  const { main } = repository()
  const h = harness({ hold: true })
  await h.core.repositories.add(main, true)
  const parent = create(h, main, { permissionMode: "bypassPermissions" })
  expect((await h.core.command(parent)).state).toBe("accepted")
  await until(() => h.core.caller(parent.thread) !== null, "the parent runs")
  const parentFolder = placeOf(h, parent.thread)
  const work = commit(parentFolder, "work.ts", "the parent's work\n")

  const token = h.tokens.get(parent.thread)
  if (token === undefined) throw new Error("The core made no driver.")
  const response = await fetch(`${h.toolUrl}/mcp/thread`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "start",
        arguments: { title: "Child", prompt: "Test it", worktree: true },
        _meta: { "claudecode/toolUseId": `toolu_${crypto.randomUUID()}` },
      },
    }),
  })
  const answer = (await response.json()) as {
    result: { isError?: boolean; content?: { text: string }[] }
  }
  expect(answer.result.isError).not.toBe(true)
  const { thread: child } = JSON.parse(
    answer.result.content?.[0]?.text ?? "{}",
  ) as { thread: string }
  await until(() => h.drivers.has(child), "the child starts")
  await until(() => h.core.caller(child) !== null, "the child runs")

  const childFolder = placeOf(h, child)
  expect(childFolder).not.toBe(parentFolder)
  expect(sh(childFolder, "rev-parse", "HEAD")).toBe(work)
  expect(readFileSync(join(childFolder, "work.ts"), "utf8")).toBe(
    "the parent's work\n",
  )
  for (const thread of [parent.thread, child]) h.drivers.get(thread)?.release()
})
