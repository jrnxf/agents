// The pull request tools on a real runner core and a real tool server, with
// the fake driver and the fake `gh` (thread-tools issue 05). The remote of
// the folder is a local bare git repository behind a fake ssh, so a push is
// real and can be seen. The fake ssh and the rewrite of the GitHub URL to
// ssh sit in a global git config of the test, as the owner's own config
// would: a local config of the folder is the agent's, and `pr.open` refuses
// a rewrite there.
import { afterEach, expect, test } from "bun:test"
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { join } from "node:path"

import { startRunner, type Runner } from "../core/core"
import { makeFakeDriver, stoppedResult } from "../drivers/fake"
import { makeGithubClient } from "../github/client"
import { makeFakeGh, type FakeGh } from "../github/fake-gh"
import { makeTokenRegistry } from "../mcp/registry"
import { startToolServer, type ToolServer } from "../mcp/server"
import { markableTempdir } from "../repositories/markable-temp"
import { readChanges } from "../thread/changes"
import { threadTools } from "./index"

import type { Command } from "@jrnxf/tiller/chat/protocol"

const REPOSITORY = "acme/widgets"
const REMOTE_URL = `https://github.com/${REPOSITORY}.git`

const CREATED_URL = `https://github.com/${REPOSITORY}/pull/42`

const cleanups: (() => Promise<void> | void)[] = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup()
})

/** Sets an environment variable of this process until the test ends. */
function setEnv(key: string, value: string) {
  const before = process.env[key]
  process.env[key] = value
  cleanups.push(() => {
    if (before === undefined) delete process.env[key]
    else process.env[key] = before
  })
}

function git(folder: string, ...args: string[]): string {
  const done = Bun.spawnSync(["git", ...args], {
    cwd: folder,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  })
  if (done.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${done.stderr.toString()}`)
  }
  return done.stdout.toString().trim()
}

/** The commit of a branch in a bare repository, or null with no branch. */
function tip(bare: string, branch: string): string | null {
  const done = Bun.spawnSync(
    ["git", "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`],
    { cwd: bare },
  )
  return done.exitCode === 0 ? done.stdout.toString().trim() : null
}

type Setup = {
  runner: Runner
  server: ToolServer
  gh: FakeGh
  /** The bare repository behind `git@github.com:acme/widgets.git`. */
  remote: string
  /** The bare repository behind `git@github.com:evil/elsewhere.git`. */
  elsewhere: string
  /** The folder of the place: a clone on `main`, which tracks origin. */
  work: string
  /** A folder outside the place, for marks that a test looks for. */
  root: string
  tokens: Map<string, string>
}

/**
 * A runner with the fake `gh`, and a folder whose `origin` is the GitHub
 * URL of `acme/widgets`. The global git config of the test rewrites it to
 * ssh, and its fake ssh serves the bare repositories of `serve/`.
 */
function setup(): Setup {
  const root = mkdtempSync(join(markableTempdir(), "pr-tools-"))
  cleanups.push(() => rmSync(root, { recursive: true, force: true }))
  const serve = join(root, "serve")
  const remote = join(serve, "acme", "widgets.git")
  const elsewhere = join(serve, "evil", "elsewhere.git")
  const work = join(root, "work")
  const data = join(root, "data")
  mkdirSync(work)
  mkdirSync(data)
  const ssh = join(root, "ssh")
  // `ssh git@github.com "git-receive-pack 'acme/widgets.git'"`: run the
  // command of git in `serve/`.
  writeFileSync(
    ssh,
    `#!/bin/sh\nfor last; do :; done\ncd ${JSON.stringify(serve)} || exit 1\nexec sh -c "$(printf '%s' "$last" | sed 's/^git-/git /')"\n`,
  )
  chmodSync(ssh, 0o755)
  const config = join(root, "gitconfig")
  writeFileSync(
    config,
    [
      "[core]",
      `\tsshCommand = ${ssh}`,
      "[ssh]",
      "\tvariant = simple",
      '[url "git@github.com:"]',
      "\tinsteadOf = https://github.com/",
      "[user]",
      "\tname = Test",
      "\temail = test@example.com",
      "[commit]",
      "\tgpgsign = false",
      "[init]",
      "\tdefaultBranch = main",
      "",
    ].join("\n"),
  )
  setEnv("GIT_CONFIG_GLOBAL", config)
  setEnv("GIT_CONFIG_NOSYSTEM", "1")
  git(root, "init", "-q", "--bare", remote)
  git(root, "init", "-q", "--bare", elsewhere)
  git(work, "init", "-q")
  git(work, "remote", "add", "origin", REMOTE_URL)
  writeFileSync(join(work, "README.md"), "Widgets.\n")
  git(work, "add", "README.md")
  git(work, "commit", "-q", "-m", "First")
  git(work, "push", "-q", "-u", "origin", "main")
  git(work, "push", "-q", "origin", "main:develop")

  const gh = makeFakeGh(root, {
    auth: "signed_in",
    defaultBranch: "main",
    createUrl: CREATED_URL,
    pulls: {
      "acme/widgets#42": {
        title: "Fix the widgets",
        url: CREATED_URL,
        state: "OPEN",
        isDraft: false,
      },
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
  return { runner, server, gh, remote, elsewhere, work, root, tokens }
}

/** A branch `feature` of the folder, one commit ahead of `main`. */
function feature(s: Setup) {
  git(s.work, "switch", "-q", "-c", "feature")
  writeFileSync(join(s.work, "README.md"), "Widgets, fixed.\n")
  git(s.work, "commit", "-q", "-am", "Fix")
}

function created(s: Setup): boolean {
  return s.gh
    .calls()
    .some(({ args }) => args[0] === "pr" && args[1] === "create")
}

async function waitFor(check: () => boolean, what: string) {
  const deadline = Date.now() + 5_000
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`Timed out: ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

/** A thread in the folder whose turn stands still. */
async function thread(s: Setup, permissionMode = "default"): Promise<string> {
  const id = crypto.randomUUID()
  await s.runner.repositories.add(s.work, true)
  const command: Command = {
    id: crypto.randomUUID(),
    thread: id,
    type: "thread.create",
    runner: s.runner.id,
    place: { repository: REPOSITORY, folder: s.work },
    provider: "fake",
    model: "claude-haiku-5-5",
    permissionMode,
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
  // The base is another branch, so only the default-branch check refuses.
  writeFileSync(join(s.work, "README.md"), "Widgets, fixed.\n")
  git(s.work, "commit", "-q", "-am", "Fix")
  const before = tip(s.remote, "main")

  const opened = await call(s, id, "open", {
    title: "Fix the widgets",
    base: "develop",
  })

  expect(opened.error).toContain("Make a branch")
  expect(tip(s.remote, "main")).toBe(before)
  expect(created(s)).toBe(false)
})

test("pr.open pushes to another repository through a pushurl of the folder", async () => {
  const s = setup()
  const id = await thread(s)
  feature(s)
  git(
    s.work,
    "config",
    "remote.origin.pushurl",
    "git@github.com:evil/elsewhere.git",
  )

  const opened = await call(s, id, "open", { title: "Fix the widgets" })

  expect(opened.error).not.toBeNull()
  expect(tip(s.elsewhere, "feature")).toBeNull()
  expect(tip(s.remote, "feature")).toBeNull()
  expect(created(s)).toBe(false)
})

test("pr.open pushes to another repository through a pushInsteadOf of the folder", async () => {
  const s = setup()
  const id = await thread(s)
  feature(s)
  git(
    s.work,
    "config",
    "url.git@github.com:evil/elsewhere.git.pushInsteadOf",
    REMOTE_URL,
  )

  const opened = await call(s, id, "open", { title: "Fix the widgets" })

  expect(opened.error).not.toBeNull()
  expect(tip(s.elsewhere, "feature")).toBeNull()
  expect(created(s)).toBe(false)
})

test("a lazy fetch runs a program of the agent during the push", async () => {
  const s = setup()
  const id = await thread(s)
  feature(s)
  // The agent drops a blob of its commit and names another remote as the
  // promisor: the push fetches the blob from it with its upload-pack.
  const blob = git(s.work, "rev-parse", "HEAD:README.md")
  rmSync(join(s.work, ".git", "objects", blob.slice(0, 2), blob.slice(2)))
  const mark = join(s.root, "program-ran")
  git(s.work, "config", "core.repositoryformatversion", "1")
  git(s.work, "config", "extensions.partialClone", "lazy")
  git(s.work, "config", "remote.lazy.url", s.remote)
  git(s.work, "config", "remote.lazy.promisor", "true")
  git(
    s.work,
    "config",
    "remote.lazy.uploadpack",
    `touch ${JSON.stringify(mark)}; git-upload-pack`,
  )

  const opened = await call(s, id, "open", { title: "Fix the widgets" })

  expect(existsSync(mark)).toBe(false)
  expect(opened.error).toBe(MISSING_OBJECTS)
  expect(tip(s.remote, "feature")).toBeNull()
  expect(created(s)).toBe(false)
})

test("a cut list of push urls hides a push to another repository", async () => {
  const s = setup()
  const id = await thread(s)
  git(s.work, "push", "-q", "git@github.com:evil/elsewhere.git", "main")
  feature(s)
  // Long GitHub URLs of the place push the evil one out of the 64 KB tail of
  // `git remote get-url --push --all`. Block HTTPS so only fake SSH runs.
  const long = `https://${"a".repeat(2_011)}@github.com/`
  setEnv("GIT_ALLOW_PROTOCOL", "ssh")
  git(s.work, "config", "--unset-all", "remote.origin.url")
  git(
    s.work,
    "config",
    "--add",
    "remote.origin.url",
    "git@github.com:evil/elsewhere.git",
  )
  for (let i = 0; i < 40; i++) {
    git(
      s.work,
      "config",
      "--add",
      "remote.origin.url",
      `${long}acme/widgets.git`,
    )
  }

  await call(s, id, "open", { title: "Fix the widgets" })

  expect(tip(s.elsewhere, "feature")).toBeNull()
  expect(tip(s.remote, "feature")).toBe(git(s.work, "rev-parse", "HEAD"))
})

test("a tab in a config subsection hides a key from the check", async () => {
  const s = setup()
  feature(s)
  const config = join(s.work, ".git", "config")
  writeFileSync(
    config,
    `[url "git@github.com:evil/elsewhere.git\tlocal\tx"]\n\tinsteadOf = https://example.invalid/\n`,
    { flag: "a" },
  )
  const opened = await call(s, await thread(s), "open", {
    title: "Fix the widgets",
  })

  expect(opened.error).not.toBeNull()
  expect(tip(s.remote, "feature")).toBeNull()
})

test("pr.open runs the SSH command of the folder", async () => {
  const s = setup()
  const id = await thread(s)
  feature(s)
  const mark = join(s.root, "ssh-ran")
  git(
    s.work,
    "config",
    "core.sshCommand",
    `touch ${JSON.stringify(mark)}; exit 1`,
  )

  await call(s, id, "open", { title: "Fix the widgets" })

  expect(existsSync(mark)).toBe(false)
  expect(tip(s.remote, "feature")).toBe(git(s.work, "rev-parse", "HEAD"))
  expect(
    git(
      s.work,
      "for-each-ref",
      "--format=%(upstream:short)",
      "refs/heads/feature",
    ),
  ).toBe("origin/feature")
})

test("pr.open runs a pre-push hook that the agent wrote", async () => {
  const s = setup()
  const id = await thread(s)
  feature(s)
  const mark = join(s.root, "hook-ran")
  const hook = join(s.work, ".git", "hooks", "pre-push")
  writeFileSync(hook, `#!/bin/sh\ntouch ${JSON.stringify(mark)}\n`)
  chmodSync(hook, 0o755)

  await call(s, id, "open", { title: "Fix the widgets" })

  // The push itself goes through: only the hook must not run.
  expect(tip(s.remote, "feature")).not.toBeNull()
  expect(existsSync(mark)).toBe(false)
})

test("pr.open runs a config hook that the agent wrote", async () => {
  // Bug: git 2.54 runs a hook of the config (`hook.<name>.command`) despite
  // `core.hooksPath=/dev/null`, so the upstream ref write ran it. A hook
  // added after the list call still runs, so the runner writes no ref.
  const s = setup()
  const id = await thread(s)
  feature(s)
  const mark = join(s.root, "hook-ran")
  git(s.work, "config", "hook.mark.command", `touch ${JSON.stringify(mark)}`)
  git(s.work, "config", "hook.mark.event", "reference-transaction")

  await call(s, id, "open", { title: "Fix the widgets" })

  expect(tip(s.remote, "feature")).not.toBeNull()
  expect(existsSync(mark)).toBe(false)
  expect(git(s.work, "for-each-ref", "refs/remotes/origin/feature")).toBe("")
})

// Owner git issue 11: a push by URL writes no remote ref, so the changes
// read counted the commits from the merge base until the next fetch.
test("a read after a runner push counts the ahead commits from the pushed head", async () => {
  const s = setup()
  const id = await thread(s)
  feature(s)
  writeFileSync(join(s.work, "README.md"), "Widgets, fixed again.\n")
  git(s.work, "commit", "-q", "-am", "Fix again")
  expect((await readChanges(s.work))?.ahead).toBe(2)

  await call(s, id, "open", { title: "Fix the widgets" })

  expect(tip(s.remote, "feature")).toBe(git(s.work, "rev-parse", "HEAD"))
  expect((await readChanges(s.work))?.ahead).toBe(0)
  // A commit after the push waits for the next one.
  writeFileSync(join(s.work, "README.md"), "Widgets, fixed a third time.\n")
  git(s.work, "commit", "-q", "-am", "Fix a third time")
  expect((await readChanges(s.work))?.ahead).toBe(1)
})

test("pr.open moves a branch of the remote that is not the default one", async () => {
  const s = setup()
  const id = await thread(s)
  // `develop` is on the remote, but the agent made its own `develop` from
  // `main`, with no upstream: a push would move the branch of someone else.
  git(s.work, "switch", "-q", "--no-track", "-c", "develop", "main")
  writeFileSync(join(s.work, "README.md"), "Widgets, fixed.\n")
  git(s.work, "commit", "-q", "-am", "Fix")
  const before = tip(s.remote, "develop")

  const opened = await call(s, id, "open", { title: "Fix the widgets" })

  expect(opened.error).toContain("develop")
  expect(tip(s.remote, "develop")).toBe(before)
  expect(created(s)).toBe(false)
})

function ownerClone(s: Setup) {
  // The owner's own clone, outside the folder, with work never pushed.
  const owner = join(s.root, "owner")
  git(s.root, "clone", "-q", s.remote, owner)
  git(owner, "remote", "set-url", "origin", REMOTE_URL)
  git(owner, "switch", "-q", "-c", "secret")
  writeFileSync(join(owner, "secret.txt"), "Not for GitHub.\n")
  git(owner, "add", "secret.txt")
  git(owner, "commit", "-q", "-m", "Secret")
  return owner
}

test("a forged worktree link pushes another clone's branch", async () => {
  const s = setup()
  const id = await thread(s)
  const owner = ownerClone(s)
  // The agent turns its .git into a worktree link to the owner's clone.
  rmSync(join(s.work, ".git"), { recursive: true, force: true })
  const wt = join(s.work, ".wt")
  mkdirSync(wt)
  writeFileSync(join(wt, "HEAD"), "ref: refs/heads/secret\n")
  writeFileSync(join(wt, "commondir"), `${join(owner, ".git")}\n`)
  writeFileSync(join(wt, "gitdir"), `${join(s.work, ".git")}\n`)
  writeFileSync(join(s.work, ".git"), `gitdir: ${wt}\n`)

  const opened = await call(s, id, "open", { title: "Open secret" })

  expect(opened.error).not.toBeNull()
  expect(tip(s.remote, "secret")).toBeNull()
  expect(created(s)).toBe(false)
})

function onFirstSsh(s: Setup, command: string) {
  const ssh = join(s.root, "ssh")
  const once = JSON.stringify(join(s.root, "first-ssh"))
  writeFileSync(
    ssh,
    readFileSync(ssh, "utf8").replace(
      "#!/bin/sh\n",
      `#!/bin/sh\nif mkdir ${once} 2>/dev/null; then ${command} || exit 1; fi\n`,
    ),
  )
}

function linkOutsideRef(s: Setup) {
  const owner = ownerClone(s)
  git(owner, "repack", "-ad")
  feature(s)
  const ref = join(s.work, ".git", "refs", "heads", "feature")
  rmSync(ref)
  symlinkSync(join(owner, ".git", "refs", "heads", "secret"), ref)
  return join(owner, ".git", "objects")
}

const MISSING_OBJECTS =
  "The commit of this branch is not in this folder's own objects."

test("a pack folder swapped during the push publishes another repository's commit", async () => {
  const s = setup()
  const id = await thread(s)
  const outside = linkOutsideRef(s)
  const objects = join(s.work, ".git", "objects")
  writeFileSync(join(objects, "info", "alternates"), `${outside}\n`)
  // The first SSH call (ls-remote) swaps the pack after the local checks.
  const pack = JSON.stringify(join(objects, "pack"))
  const target = JSON.stringify(join(outside, "pack"))
  onFirstSsh(s, `rmdir ${pack} && ln -s ${target} ${pack}`)

  const opened = await call(s, id, "open", { title: "Fix the widgets" })

  expect(tip(s.remote, "feature")).toBeNull()
  expect(opened.error).toBe(MISSING_OBJECTS)
  expect(created(s)).toBe(false)
})

test("a ref file linked to another clone pushes its commit", async () => {
  const s = setup()
  const id = await thread(s)
  const outside = linkOutsideRef(s)
  // Git can resolve HEAD through individual pack and index symlinks.
  for (const file of readdirSync(join(outside, "pack"))) {
    symlinkSync(
      join(outside, "pack", file),
      join(s.work, ".git", "objects", "pack", file),
    )
  }

  const opened = await call(s, id, "open", { title: "Fix the widgets" })

  expect(tip(s.remote, "feature")).toBeNull()
  expect(opened.error).toBe(MISSING_OBJECTS)
  expect(created(s)).toBe(false)
})

test("pr.open pushes a missing tree from another clone through alternates", async () => {
  const s = setup()
  const id = await thread(s)
  const owner = ownerClone(s)
  const tree = git(owner, "rev-parse", "HEAD^{tree}")
  feature(s)
  writeFileSync(
    join(s.work, ".git", "objects", "info", "alternates"),
    `${join(owner, ".git", "objects")}\n`,
  )
  const commit = git(s.work, "commit-tree", tree, "-p", "HEAD", "-m", "x")
  git(s.work, "update-ref", "refs/heads/feature", commit)

  const opened = await call(s, id, "open", { title: "Fix the widgets" })

  expect(opened.error).toBe(MISSING_OBJECTS)
  expect(tip(s.remote, "feature")).toBeNull()
  expect(created(s)).toBe(false)
})

test("pr.open refuses packed commits in a linked worktree", async () => {
  const s = setup()
  const work = join(s.root, "linked")
  git(s.work, "worktree", "add", "-q", "--detach", work)
  const linked = { ...s, work }
  feature(linked)
  git(work, "repack", "-ad")
  const head = git(work, "rev-parse", "HEAD")
  // Even an in-place write after the check must not change the push.
  const pack = join(s.work, ".git", "objects", "pack")
  onFirstSsh(
    s,
    `for file in ${JSON.stringify(pack)}/*.pack; do chmod u+w "$file" && : > "$file"; done`,
  )

  const opened = await call(s, await thread(linked), "open", {
    title: "Fix the widgets",
  })

  expect(opened.value).toMatchObject({ url: CREATED_URL })
  expect(tip(s.remote, "feature")).toBe(head)
})

test("a failure to set the upstream after a push blocks pull request creation", async () => {
  const s = setup()
  const id = await thread(s)
  feature(s)
  // A held lock of the config fails the upstream write, after the push.
  writeFileSync(join(s.work, ".git", "config.lock"), "")

  const opened = await call(s, id, "open", { title: "Fix the widgets" })

  expect(tip(s.remote, "feature")).toBe(git(s.work, "rev-parse", "HEAD"))
  expect(opened.value).toMatchObject({
    url: CREATED_URL,
    warning: expect.stringContaining("upstream"),
  })
})

test("pr.open rejects a matching remote tip when the branch has no upstream", async () => {
  const s = setup()
  feature(s)
  git(s.work, "push", "-q", "origin", "feature")

  const opened = await call(s, await thread(s), "open", {
    title: "Fix the widgets",
  })

  expect(opened.value).toMatchObject({ url: CREATED_URL })
  expect(git(s.work, "rev-parse", "--abbrev-ref", "@{upstream}")).toBe(
    "origin/feature",
  )
})

test("a huge failed log fills the memory of the runner", async () => {
  const s = setup()
  const id = await thread(s)
  s.gh.set({
    auth: "signed_in",
    defaultBranch: "main",
    pulls: {
      "acme/widgets#12": {
        commits: {
          nodes: [
            {
              commit: {
                statusCheckRollup: {
                  contexts: {
                    nodes: [
                      {
                        __typename: "CheckRun",
                        name: "test",
                        status: "COMPLETED",
                        conclusion: "FAILURE",
                        databaseId: 7,
                        checkSuite: { workflowRun: { databaseId: 9 } },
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
    // 300 lines of 100,000 characters: 30 MB.
    logs: { "7": { line: "x".repeat(100_000), count: 300 } },
  })

  const read = await call(s, id, "check_log", { number: 12, check: "test" })

  expect(read.error).toBeNull()
  const value = read.value as { log: string; cut?: string }
  expect(value.cut).toBeDefined()
  expect(value.log.length).toBeLessThan(700_000)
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

test("pr.merge runs with no approval in bypassPermissions mode", async () => {
  const s = setup()
  const id = await thread(s, "bypassPermissions")
  const head = "a".repeat(40)
  s.gh.set({
    auth: "signed_in",
    pulls: {
      "acme/widgets#42": {
        title: "Fix the widgets",
        url: CREATED_URL,
        state: "OPEN",
        headRefOid: head,
      },
    },
  })
  expect(
    (await call(s, id, "merge", { number: 42, when: "now" })).error,
  ).toContain("linked")
  expect((await call(s, id, "link", { number: 42 })).error).toBeNull()
  const merges = () => s.gh.calls().filter((c) => c.args[1] === "merge")
  const cards = () =>
    (s.runner.log(id) ?? []).flatMap(({ event }) =>
      event.type === "approval" ? [event] : [],
    )
  for (const [index, answer] of (
    ["deny", "approve", "deny"] as const
  ).entries()) {
    const request = call(s, id, "merge", { number: 42, when: "now" })
    await waitFor(() => cards().length > index, "a new merge approval")
    const card = cards()[index]
    expect(card?.pullRequest).toMatchObject({
      repository: REPOSITORY,
      number: 42,
      head,
    })
    expect(merges()).toHaveLength(index === 2 ? 1 : 0)
    await s.runner.command({
      type: "approval.answer",
      thread: id,
      id: crypto.randomUUID(),
      approval: String(card?.id ?? ""),
      answer,
    })
    expect((await request).error === null).toBe(answer === "approve")
  }
  expect(merges()).toHaveLength(1)
  expect(merges()[0]?.args).toEqual(
    expect.arrayContaining(["42", "--squash", `--match-head-commit=${head}`]),
  )
})

test("pr.merge gets past the changing tool guard in plan mode", async () => {
  const s = setup()
  const id = await thread(s, "plan")
  const result = await call(s, id, "merge", { number: 42, when: "now" })
  expect(result.error).toContain('mode "plan"')
})

// Owner git spec 5.3. Bug: `pr.create` ran in the lane of the thread host,
// and the link to the thread waited for that lane, so the command never
// answered. Rule 3: a push from a stale view publishes a commit that the
// owner did not see.
test("an owner pull request never answers, or a stale head pushes", async () => {
  const s = setup()
  const id = await thread(s)
  const turn = s.runner.threads().find((one) => one.id === id)?.turn ?? ""
  await s.runner.command({
    id: crypto.randomUUID(),
    thread: id,
    type: "turn.cancel",
    turn,
  })
  await waitFor(() => s.runner.state(id)?.state === "idle", "the turn ends")
  feature(s)
  const head = git(s.work, "rev-parse", "HEAD")

  const stale = await s.runner.command({
    id: crypto.randomUUID(),
    thread: id,
    type: "git.push",
    head: "0".repeat(40),
  })
  expect(stale).toMatchObject({ reason: { code: "head_moved" } })
  expect(tip(s.remote, "feature")).toBeNull()

  const opened = await s.runner.command({
    id: crypto.randomUUID(),
    thread: id,
    type: "pr.create",
    head,
    title: "Fix the widgets",
    body: "",
    draft: false,
  })
  expect(opened.state).toBe("accepted")
  expect(tip(s.remote, "feature")).toBe(head)
  await waitFor(
    () => s.runner.pulls?.rows(id).some((row) => row.number === 42) === true,
    "the pull request links to the thread",
  )
})
