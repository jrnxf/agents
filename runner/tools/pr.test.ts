// The pull request tools on a real runner core and a real tool server, with
// the fake driver and the fake `gh` (thread-tools issue 05). The remote of
// the folder is a local bare git repository, reached through the GitHub URL
// of the place with `insteadOf`, so a push is real and can be seen.
import { afterEach, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { startRunner, type Runner } from "../core/core"
import { makeFakeDriver, stoppedResult } from "../drivers/fake"
import { makeGithubClient } from "../github/client"
import { makeFakeGh, type FakeGh } from "../github/fake-gh"
import { makeTokenRegistry } from "../mcp/registry"
import { startToolServer, type ToolServer } from "../mcp/server"
import { threadTools } from "./index"

import type { Command } from "@jrnxf/agents/chat/protocol"

const REPOSITORY = "acme/widgets"
const REMOTE_URL = `https://github.com/${REPOSITORY}.git`

const cleanups: (() => Promise<void> | void)[] = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup()
})

function git(folder: string, ...args: string[]): string {
  const done = Bun.spawnSync(
    [
      "git",
      "-c",
      "commit.gpgsign=false",
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.com",
      ...args,
    ],
    { cwd: folder, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } },
  )
  if (done.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${done.stderr.toString()}`)
  }
  return done.stdout.toString().trim()
}

type Setup = {
  runner: Runner
  server: ToolServer
  gh: FakeGh
  /** The bare repository behind `origin`. */
  remote: string
  /** The folder of the place: a clone on `main`. */
  work: string
  tokens: Map<string, string>
}

/**
 * A runner with the fake `gh`, and a folder whose `origin` is the GitHub
 * URL of `acme/widgets`, rewritten to a local bare repository.
 */
function setup(): Setup {
  const root = mkdtempSync(join(tmpdir(), "pr-tools-"))
  cleanups.push(() => rmSync(root, { recursive: true, force: true }))
  const remote = join(root, "remote.git")
  const work = join(root, "work")
  const data = join(root, "data")
  mkdirSync(work)
  mkdirSync(data)
  git(root, "init", "-q", "--bare", "-b", "main", remote)
  git(work, "init", "-q", "-b", "main")
  git(work, "remote", "add", "origin", REMOTE_URL)
  git(work, "config", `url.${remote}.insteadOf`, REMOTE_URL)
  writeFileSync(join(work, "README.md"), "Widgets.\n")
  git(work, "add", "README.md")
  git(work, "commit", "-q", "-m", "First")
  git(work, "push", "-q", "origin", "main")

  const gh = makeFakeGh(root, {
    auth: "signed_in",
    defaultBranch: "main",
    pulls: {
      "other/thing#5": {
        title: "A change elsewhere",
        url: "https://github.com/other/thing/pull/5",
        state: "OPEN",
        isDraft: false,
      },
    },
  })
  const registry = makeTokenRegistry()
  const server = startToolServer({ registry, tools: threadTools, log() {} })
  const tokens = new Map<string, string>()
  const runner = startRunner({
    folder: data,
    processes: {
      startedAt: async () => null,
      bootedAt: async () => 0,
      end: async () => {},
    },
    keepAwake: { setTurns() {}, stop() {} },
    github: makeGithubClient({ gh: gh.path, env: gh.env }),
    makeDriver({ thread, sink }) {
      tokens.set(thread, server.access(thread).token)
      return makeFakeDriver({
        sink,
        script: () => ({ steps: [{ kind: "hold" }], result: stoppedResult }),
      })
    },
  })
  server.bind(runner)
  cleanups.push(async () => {
    await server.stop()
    await runner.stop()
  })
  return { runner, server, gh, remote, work, tokens }
}

async function waitFor(check: () => boolean, what: string) {
  const deadline = Date.now() + 5_000
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`Timed out: ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

/** A thread in the folder whose turn stands still. */
async function thread(s: Setup): Promise<string> {
  const id = crypto.randomUUID()
  const command: Command = {
    id: crypto.randomUUID(),
    thread: id,
    type: "thread.create",
    runner: s.runner.id,
    place: { repository: REPOSITORY, folder: s.work },
    provider: "fake",
    model: "claude-haiku-5-5",
    permissionMode: "default",
    message: { id: crypto.randomUUID(), text: "Go." },
  }
  expect((await s.runner.command(command)).state).toBe("accepted")
  await waitFor(() => s.runner.caller(id) !== null, "the turn runs")
  return id
}

/** Calls a tool of the `pr` path as Claude Code does. */
async function call(
  s: Setup,
  caller: string,
  name: string,
  args: Record<string, unknown>,
): Promise<{ error: string | null; value: unknown }> {
  const response = await fetch(`${s.server.url}/mcp/pr`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${s.tokens.get(caller) ?? ""}`,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name,
        arguments: args,
        _meta: { "claudecode/toolUseId": `toolu_${crypto.randomUUID()}` },
      },
    }),
  })
  expect(response.status).toBe(200)
  const { result } = (await response.json()) as {
    result: { isError?: boolean; content?: { text: string }[] }
  }
  const text = result.content?.[0]?.text ?? ""
  return result.isError === true
    ? { error: text, value: null }
    : { error: null, value: JSON.parse(text) as unknown }
}

test("pr.open on the default branch pushes to it", async () => {
  const s = setup()
  const id = await thread(s)
  // A commit on `main` that the remote lacks: a push would take it there.
  writeFileSync(join(s.work, "README.md"), "Widgets, fixed.\n")
  git(s.work, "commit", "-q", "-am", "Fix")
  const before = git(s.remote, "rev-parse", "main")

  const opened = await call(s, id, "open", { title: "Fix the widgets" })

  expect(opened.error).toContain("Make a branch")
  expect(git(s.remote, "rev-parse", "main")).toBe(before)
  expect(
    s.gh.calls().some(({ args }) => args[0] === "pr" && args[1] === "create"),
  ).toBe(false)
})

test("pr.link takes a pull request of another repository", async () => {
  const s = setup()
  const id = await thread(s)

  const linked = await call(s, id, "link", {
    url: "https://github.com/other/thing/pull/5",
  })

  expect(linked.error).toContain("not in acme/widgets")
  expect(
    s.runner.log(id)?.some((entry) => entry.event.type === "pr.link"),
  ).toBe(false)
})
