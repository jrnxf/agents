// The mirror of a repository and the clone from it (M4 6.7, D12), with real
// git. A local bare repository is "GitHub". The sandbox of these tests runs
// each command on this machine, in a temp folder in place of /work. The
// Podman sandbox tests run the same clone in a real container.

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test"
import { existsSync } from "node:fs"
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { ToolError, type ToolSandbox } from "../define"
import {
  changeLimits,
  createMirrors,
  hasClone,
  MissingCommitError,
  UnreadableFileError,
  type Mirrors,
} from "./mirror"

import type { CommandStatus } from "../sandbox"

// Each test here runs a chain of real git processes, about 50 for one that
// clones three times, one after another. On a free machine a clone test takes
// 1 s or less. On a machine with 6 times more runnable processes than cores
// (a full preflight next to other work) the same chain takes 5 to 9 s. No step
// hangs: every git call is slower by the same factor. So the limit leaves room
// for the load and stays far under the time limit of git in the service.
setDefaultTimeout(30_000)

const repository = "example/repo"

let root = ""

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "mirror-test-"))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

// No config of this machine changes what git does here.
const gitEnv = {
  PATH: process.env.PATH ?? "",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.com",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.com",
}

function git(cwd: string, ...args: string[]): string {
  const result = Bun.spawnSync(["git", ...args], { cwd, env: gitEnv })
  if (!result.success) {
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`)
  }
  return result.stdout.toString().trim()
}

// A bare repository whose default branch is `trunk`, and a function that adds
// a commit to that branch and returns its id.
function github() {
  const bare = join(root, "github", `${repository}.git`)
  const work = join(root, "author")
  git(root, "init", "--quiet", "--bare", "--initial-branch=trunk", bare)
  git(root, "init", "--quiet", "--initial-branch=trunk", work)
  async function commit(text: string): Promise<string> {
    await Bun.write(join(work, "notes.txt"), text)
    git(work, "add", "notes.txt")
    git(work, "commit", "--quiet", "-m", text)
    git(work, "push", "--quiet", bare, "trunk")
    // The files that a plain HTTP server needs to serve the repository.
    git(bare, "update-server-info")
    return git(work, "rev-parse", "HEAD")
  }
  const refs = () => git(bare, "for-each-ref")
  return { bare, commit, refs }
}

// A sandbox of one run on this machine: a temp folder in place of /work.
function hostSandbox(name: string) {
  const dir = join(root, "sandboxes", name)
  const here = (text: string) => text.replaceAll("/work/", `${dir}/`)
  const calls = new Map<string, CommandStatus>()
  const sandbox: ToolSandbox = {
    commandSec: 60,
    async exec(callId, command) {
      const result = Bun.spawnSync(["sh", "-c", `{ ${here(command)}\n} 2>&1`], {
        cwd: root,
        env: gitEnv,
      })
      calls.set(callId, {
        state: "ended",
        exitCode: result.exitCode,
        timedOut: false,
        durationMs: 0,
        output: result.stdout.toString(),
      })
    },
    status: async (callId) => calls.get(callId) ?? { state: "none" },
    kill: async () => {},
    async readFile(path) {
      const file = Bun.file(here(path))
      return (await file.exists()) ? await file.bytes() : undefined
    },
    async writeFile(path, bytes) {
      await Bun.write(here(path), bytes)
    },
  }
  const repo = join(dir, "repo")
  return { sandbox, dir, repo }
}

const run = (runId: string, baseCommit: string | null = null) => ({
  agentId: "coder",
  repository,
  runId,
  branch: `agent/coder/${runId}`,
  baseCommit,
})

async function cloneRun(
  mirrors: Mirrors,
  runId: string,
  baseCommit: string | null = null,
) {
  const host = hostSandbox(runId)
  const checkout = await mirrors.prepare(run(runId, baseCommit))
  await checkout.clone(host.sandbox)
  return { ...host, baseCommit: checkout.baseCommit }
}

const localMirrors = () =>
  createMirrors({
    dir: join(root, "mirrors"),
    remoteUrl: (name) => join(root, "github", `${name}.git`),
  })

async function failureOf(work: Promise<unknown>): Promise<string> {
  const error = await work.then(
    () => undefined,
    (caught: unknown) => caught,
  )
  expect(error).toBeInstanceOf(Error)
  return (error as Error).message
}

describe("the clone of a run", () => {
  // Bugs: "a run works on an old state of the default branch", and "a git
  // push or a git fetch of the agent reaches GitHub from the sandbox".
  test("holds the default branch as it is now, with an origin that does not work", async () => {
    const remote = github()
    const mirrors = localMirrors()
    const first = await remote.commit("one")
    const early = await cloneRun(mirrors, "1")
    const second = await remote.commit("two")
    const late = await cloneRun(mirrors, "2")

    expect(early.baseCommit).toBe(first)
    expect(late.baseCommit).toBe(second)
    expect(git(late.repo, "rev-parse", "HEAD")).toBe(second)
    expect(git(late.repo, "branch", "--show-current")).toBe("agent/coder/2")
    expect(git(late.repo, "log", "--format=%H")).toBe(`${second}\n${first}`)
    expect(await Bun.file(join(late.repo, "notes.txt")).text()).toBe("two")
    expect(git(late.repo, "status", "--porcelain")).toBe("")
    // The bundle went away after the clone.
    expect((await readdir(late.dir)).toSorted()).toEqual([
      ".repo-cloned",
      "repo",
    ])

    const origin = git(late.repo, "remote", "get-url", "origin")
    expect(existsSync(origin)).toBe(false)
    git(late.repo, "commit", "--quiet", "--allow-empty", "-m", "agent work")
    const before = remote.refs()
    for (const args of [["push"], ["push", "origin", "HEAD"], ["fetch"]]) {
      const result = Bun.spawnSync(["git", ...args], {
        cwd: late.repo,
        env: gitEnv,
      })
      expect(result.exitCode).not.toBe(0)
    }
    expect(remote.refs()).toBe(before)
  })

  // Bug: after a lost volume, the run clones a newer commit than the base
  // commit in its record, and its pull request is then compared with the
  // wrong commit.
  test("of a run that cloned before holds its base commit again", async () => {
    const remote = github()
    const first = await remote.commit("one")
    await cloneRun(localMirrors(), "1")
    await remote.commit("two")

    // A new volume: no repository is in the sandbox.
    await rm(join(root, "sandboxes"), { recursive: true })
    const again = await cloneRun(localMirrors(), "1", first)
    expect(git(again.repo, "rev-parse", "HEAD")).toBe(first)

    // The mirror can be gone too.
    await rm(join(root, "mirrors"), { recursive: true })
    await rm(again.dir, { recursive: true })
    const fresh = await cloneRun(localMirrors(), "1", first)
    expect(git(fresh.repo, "rev-parse", "HEAD")).toBe(first)
  })

  // Bug: after a force-push and a lost mirror, the run fails with a raw git
  // error, though GitHub still has its base commit.
  test("fetches a base commit that left the default branch by its id, and says when it is gone", async () => {
    const remote = github()
    const first = await remote.commit("one")
    await cloneRun(localMirrors(), "1")
    git(
      remote.bare,
      "update-ref",
      "refs/heads/trunk",
      await remote.commit("two"),
    )
    git(join(root, "author"), "reset", "--quiet", "--hard", "HEAD~1")
    git(join(root, "author"), "commit", "--quiet", "--amend", "-m", "other")
    git(
      join(root, "author"),
      "push",
      "--quiet",
      "--force",
      remote.bare,
      "trunk",
    )
    await rm(join(root, "mirrors"), { recursive: true })
    await rm(join(root, "sandboxes"), { recursive: true })

    const again = await cloneRun(localMirrors(), "1", first)
    expect(git(again.repo, "rev-parse", "HEAD")).toBe(first)

    const gone = "0123456789abcdef0123456789abcdef01234567"
    const message = await failureOf(localMirrors().prepare(run("2", gone)))
    expect(message).toContain(`The base commit ${gone} of the run is not on`)
  })

  // Bugs: "the rest of a clone that was cut off blocks the next clone", and
  // "a clone overwrites the files that the agent changed".
  test("replaces a cut-off clone, and keeps a repository that is there", async () => {
    await github().commit("one")
    const host = hostSandbox("1")
    await Bun.write(join(host.dir, ".clone", ".git", "HEAD"), "half")
    await Bun.write(join(host.dir, ".clone.bundle"), "half")
    expect(await hasClone(host.sandbox)).toBe(false)

    const checkout = await localMirrors().prepare(run("1"))
    expect(await checkout.clone(host.sandbox)).toBe(true)
    expect(await hasClone(host.sandbox)).toBe(true)
    expect((await readdir(host.dir)).toSorted()).toEqual([
      ".repo-cloned",
      "repo",
    ])

    await Bun.write(join(host.repo, "notes.txt"), "agent work")
    expect(await checkout.clone(host.sandbox)).toBe(false)
    expect(await Bun.file(join(host.repo, "notes.txt")).text()).toBe(
      "agent work",
    )
    // The agent owns the repository, and its .git too. A resume must not
    // take a repository with no .git for a clone that was cut off.
    await rm(join(host.repo, ".git"), { recursive: true })
    expect(await hasClone(host.sandbox)).toBe(true)
  })

  // Bug: two runs of one agent start at one time, and one of them fails on a
  // lock of the mirror.
  test("works for runs of one agent that start together", async () => {
    const remote = github()
    const commit = await remote.commit("one")
    const mirrors = localMirrors()

    const clones = await Promise.all(
      ["1", "2", "3", "4"].map((id) => cloneRun(mirrors, id)),
    )
    expect(clones.map((clone) => clone.baseCommit)).toEqual(
      Array(4).fill(commit),
    )
  })
})

describe("the token of the mirror", () => {
  const token = "test-token-4f1c9a"
  const header = `Basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}`

  async function everyFile(folder: string): Promise<string> {
    const entries = await readdir(folder, {
      recursive: true,
      withFileTypes: true,
    })
    const texts = await Promise.all(
      entries
        .filter((entry) => entry.isFile())
        .map((entry) => readFile(join(entry.parentPath, entry.name), "latin1")),
    )
    return texts.join("\n")
  }

  // A private repository over plain HTTP.
  function privateServer(answer?: (authorization: string) => Response) {
    return Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        const authorization = request.headers.get("authorization") ?? ""
        if (answer !== undefined) return answer(authorization)
        if (authorization !== header) {
          return new Response("no", { status: 401 })
        }
        const file = Bun.file(
          join(root, "github", new URL(request.url).pathname),
        )
        return (await file.exists())
          ? new Response(file)
          : new Response("none", { status: 404 })
      },
    })
  }

  const mirrorsOf = (port: number | undefined, timeoutMs?: number) =>
    createMirrors({
      dir: join(root, "mirrors"),
      // A token for the repository of the run only.
      token: (name) =>
        name === repository
          ? Promise.resolve(token)
          : Promise.reject(new Error(`No token for ${name}.`)),
      remoteUrl: (name) => `http://127.0.0.1:${port}/${name}.git`,
      timeoutMs,
    })

  // Bugs: "the fetch of a private repository fails, as the token does not
  // reach git", and "the token stays in a file of the mirror or of the
  // sandbox".
  test("opens the private repository, and stays in no file", async () => {
    const commit = await github().commit("one")
    const server = privateServer()
    try {
      const clone = await cloneRun(mirrorsOf(server.port), "1")
      expect(clone.baseCommit).toBe(commit)

      const files =
        (await everyFile(join(root, "mirrors"))) + (await everyFile(clone.dir))
      expect(files).toContain("[core]")
      expect(files).not.toContain(token)
      expect(files).not.toContain(header.slice("Basic ".length))
    } finally {
      await server.stop(true)
    }
  })

  // Bug: GitHub ended the kept token (a revoke), and every run on the
  // repository fails until the token would have expired.
  test("asks for a new token once when the server refuses the token", async () => {
    const commit = await github().commit("one")
    const server = privateServer()
    const handed = ["revoked-token", token]
    const forgotten: string[] = []
    try {
      const mirrors = createMirrors({
        dir: join(root, "mirrors"),
        token: async () => handed.shift() ?? "none-left",
        refused: (_name, old) => forgotten.push(old),
        remoteUrl: (name) => `http://127.0.0.1:${server.port}/${name}.git`,
      })
      expect((await cloneRun(mirrors, "1")).baseCommit).toBe(commit)
      expect(forgotten).toEqual(["revoked-token"])

      // A second refusal fails the run, with no loop.
      handed.push("bad-1", "bad-2", "bad-3")
      await rm(join(root, "mirrors"), { recursive: true })
      await failureOf(mirrors.prepare(run("2")))
      expect(forgotten).toEqual(["revoked-token", "bad-1", "bad-2"])
      expect(handed).toEqual(["bad-3"])
    } finally {
      await server.stop(true)
    }
  })

  // Bug: a refusal that repeats the credential puts the token into the reason
  // of the failed run, which the feed shows and the log keeps.
  test("is in no error text, also when the server repeats it", async () => {
    const server = privateServer(
      (authorization) =>
        new Response(
          `refused ${authorization} and ${Buffer.from(authorization.slice(6), "base64")}`,
          { status: 403, headers: { "content-type": "text/plain" } },
        ),
    )
    try {
      const message = await failureOf(mirrorsOf(server.port).prepare(run("1")))
      expect(message).toContain("refused")
      expect(message).toContain("403")
      expect(message).not.toContain(token)
      expect(message).not.toContain(header.slice("Basic ".length))
      expect(message).not.toContain("\n")
    } finally {
      await server.stop(true)
    }
  })

  // Bug: a cancel of a run, or a stop for a deploy, waits for a fetch that
  // hangs, also for the fetch of another run of the agent.
  test("fetch ends at a stop, and so does the wait for its turn", async () => {
    const silent = Bun.listen({
      hostname: "127.0.0.1",
      port: 0,
      socket: { data() {} },
    })
    try {
      const mirrors = mirrorsOf(silent.port)
      const first = new AbortController()
      const second = new AbortController()
      const hung = failureOf(mirrors.prepare(run("1"), first.signal))
      const queued = failureOf(mirrors.prepare(run("2"), second.signal))
      second.abort(new Error("the second stop"))
      expect(await queued).toBe("the second stop")
      first.abort(new Error("the first stop"))
      expect(await hung).toBe("the first stop")
    } finally {
      silent.stop(true)
    }
  }, 10_000)

  // Bug: a connection to GitHub that hangs holds the start of a run for ever,
  // with a git process that holds the token.
  test("fetch that gets no answer fails at its time limit", async () => {
    const silent = Bun.listen({
      hostname: "127.0.0.1",
      port: 0,
      socket: { data() {} },
    })
    try {
      const message = await failureOf(
        mirrorsOf(silent.port, 500).prepare(run("1")),
      )
      expect(message).toContain("time limit")
    } finally {
      silent.stop(true)
    }
  }, 10_000)
})

// True when this machine can start a scope of the user manager, as the host
// does for the intake of a bundle. A sandbox has no systemd-run, and spawnSync
// throws when the program is missing, so look it up first.
const hasUserScope =
  process.platform === "linux" &&
  Bun.which("systemd-run") !== null &&
  Bun.spawnSync(
    ["systemd-run", "--user", "--scope", "--quiet", "--collect", "true"],
    {
      env: {
        PATH: process.env.PATH ?? "",
        XDG_RUNTIME_DIR:
          process.env.XDG_RUNTIME_DIR ?? `/run/user/${process.getuid?.()}`,
      },
      stdout: "ignore",
      stderr: "ignore",
    },
  ).success
if (process.platform === "linux" && !hasUserScope) {
  console.warn(
    "The git memory limit test is skipped: systemd-run --user --scope cannot start a scope here (no systemd-run on PATH, or no user manager).",
  )
}

describe("the intake of a bundle", () => {
  // A clone of a run, and a function that commits a file in its workspace
  // and returns the bundle of the work after the base, as pr.open makes it.
  async function workspace(mirrors: Mirrors) {
    const { commit } = github()
    await commit("base")
    const clone = await cloneRun(mirrors, "run-1")
    const key = (callId: string) => ({
      repository,
      runId: "run-1",
      callId,
      base: clone.baseCommit,
    })
    async function work(file: string, bytes: Uint8Array | string) {
      await Bun.write(join(clone.repo, file), bytes)
      git(clone.repo, "add", file)
      git(clone.repo, "commit", "--quiet", "-m", file)
      git(
        clone.repo,
        "bundle",
        "create",
        "--quiet",
        join(clone.dir, "work.bundle"),
        `${clone.baseCommit}..HEAD`,
      )
      return Bun.file(join(clone.dir, "work.bundle")).bytes()
    }
    return { clone, key, work }
  }

  // Bug: the sandbox commits again after the card, and the pull request
  // holds work that the owner never reviewed.
  test("keeps each imported commit, and reads only a commit that the run imported", async () => {
    const mirrors = localMirrors()
    const { clone, key, work } = await workspace(mirrors)
    const first = await mirrors.receive(key("call-1"), await work("a.txt", "a"))
    // A later call of the same run, from a workspace that committed again.
    const later = await mirrors.receive(key("call-2"), await work("b.txt", "b"))
    const base = { repository, runId: "run-1", base: clone.baseCommit }

    const approved = await mirrors.imported(base, first.head)
    expect(approved).toEqual(first)
    expect(approved.files.map((file) => file.path)).toEqual(["a.txt"])
    expect(later.head).not.toBe(first.head)
    // The base is in the mirror, but no receive of the run imported it.
    expect(await failureOf(mirrors.imported(base, clone.baseCommit))).toContain(
      "imported no commit",
    )
    expect(
      await failureOf(
        mirrors.imported({ ...base, runId: "run-2" }, first.head),
      ),
    ).toContain("imported no commit")
  })

  // Bug: a hostile sandbox sends a huge bundle, or one with millions of small
  // objects, and git in the service spends the disk, the memory and the
  // time of the host on it.
  test("refuses a bundle over the size or the object count before git reads it", async () => {
    const mirrors = localMirrors()
    const { key, work } = await workspace(mirrors)
    const bundle = await work("a.txt", "a")

    const large = new Uint8Array(16 * 1024 * 1024 + 1)
    large.set(bundle)
    expect(await failureOf(mirrors.receive(key("large"), large))).toContain(
      "over the limit of 16777216",
    )

    // The same bundle, with a pack header that counts 20 001 objects.
    const many = bundle.slice()
    const pack = Buffer.from(many).indexOf("\n\nPACK") + 2
    new DataView(many.buffer).setUint32(pack + 8, 20_001)
    expect(await failureOf(mirrors.receive(key("many"), many))).toContain(
      "20001 objects, over the limit of 20000",
    )

    const mirror = join(root, "mirrors", "example", "repo.git")
    expect(git(root, `--git-dir=${mirror}`, "for-each-ref", "refs/calls")).toBe(
      "",
    )
  })

  // Bug: a bundle of a few hundred KiB holds a blob of zeros that grows to
  // hundreds of MiB when git unpacks it, and the service runs out of memory.
  test.skipIf(!hasUserScope)(
    "stops git at the memory limit of its scope, with a message for the model",
    async () => {
      const mirrors = createMirrors({
        dir: join(root, "mirrors"),
        remoteUrl: (name) => join(root, "github", `${name}.git`),
        gitScope: "systemd",
        // The host gives 1G. A smaller limit keeps the test fast.
        gitMemory: "64M",
      })
      const { key, work } = await workspace(mirrors)
      const bundle = await work("zeros.bin", new Uint8Array(200_000_000))
      expect(bundle.byteLength).toBeLessThan(1024 * 1024)
      expect(await failureOf(mirrors.receive(key("zeros"), bundle))).toContain(
        "memory over its limit of 64M",
      )
    },
    30_000,
  )
})

describe("the work of a run", () => {
  // Bug: "a small bundle with one very large file takes all the memory of
  // the service", as a pack holds a file of zeros in a thousandth of its
  // size, and the service reads each file whole to send it to GitHub.
  test("a file over the size limit fails the receive, before a card", async () => {
    const hub = github()
    const base = await hub.commit("one")
    const mirrors = createMirrors({
      dir: join(root, "mirrors"),
      remoteUrl: (name) => join(root, "github", `${name}.git`),
      maxFileBytes: 1024,
    })
    await mirrors.prepare(run("1"))

    const work = join(root, "agent")
    git(root, "clone", "--quiet", hub.bare, work)
    const receive = async (callId: string, name: string, bytes: number) => {
      await Bun.write(join(work, name), new Uint8Array(bytes))
      git(work, "add", name)
      git(work, "commit", "--quiet", "-m", name)
      const file = join(root, `${callId}.bundle`)
      git(work, "bundle", "create", "--quiet", file, `${base}..HEAD`)
      return mirrors.receive(
        { repository, runId: "1", callId, base },
        await Bun.file(file).bytes(),
      )
    }

    const fits = await receive("call-1", "small.bin", 1024)
    expect(fits.files.map((file) => file.path)).toEqual(["small.bin"])
    const error = await receive("call-2", "large.bin", 1025).then(
      () => undefined,
      (caught: unknown) => caught,
    )
    expect(error).toBeInstanceOf(ToolError)
    expect((error as Error).message).toContain("large.bin")
  })
})

describe("the review of a card", () => {
  // Bugs: a card of a large pull request puts megabytes of patches into its
  // row and into the page, and a path with a space or a letter outside
  // ASCII gets the patch of another file, or none.
  test("gets the whole text of each file under the caps, and no patch for a binary or a large file", async () => {
    const hub = github()
    const work = join(root, "author")
    await Bun.write(join(work, "docs", "guide é.md"), "# Guide\n\nOld line.\n")
    git(work, "add", ".")
    git(work, "commit", "--quiet", "-m", "docs")
    git(work, "push", "--quiet", hub.bare, "trunk")
    const base = git(work, "rev-parse", "HEAD")
    const mirrors = localMirrors()
    await mirrors.prepare(run("1"))

    await Bun.write(
      join(work, "docs", "guide é.md"),
      "# Guide\n\nNew line.\nAnd one more.\n",
    )
    await Bun.write(join(work, "image.bin"), new Uint8Array([0, 1, 2, 0, 3]))
    await Bun.write(
      join(work, "big.txt"),
      "a line of text\n".repeat(changeLimits.fileBytes / 15 + 1),
    )
    // Eleven files of 200 KiB: ten fit in the cap of all the patches.
    const part = "x".repeat(99) + "\n"
    for (let index = 0; index < 11; index++) {
      await Bun.write(
        join(work, "parts", `part-${String(index).padStart(2, "0")}.txt`),
        part.repeat(2048),
      )
    }
    git(work, "add", ".")
    git(work, "commit", "--quiet", "-m", "work")
    const bundle = join(root, "work.bundle")
    git(work, "bundle", "create", "--quiet", bundle, `${base}..HEAD`)
    const received = await mirrors.receive(
      { repository, runId: "1", callId: "call-1", base },
      await Bun.file(bundle).bytes(),
    )

    const files = await mirrors.changes(repository, received)
    const byPath = new Map(files.map((file) => [file.path, file]))
    expect(files.map((file) => file.path)).toEqual(
      received.files.map((file) => file.path),
    )
    expect(byPath.get("docs/guide é.md")).toEqual({
      path: "docs/guide é.md",
      status: "modified",
      added: 2,
      removed: 1,
      patch:
        "@@ -1,3 +1,4 @@\n # Guide\n \n-Old line.\n+New line.\n+And one more.",
      omitted: null,
    })
    expect(byPath.get("image.bin")).toMatchObject({
      patch: null,
      omitted: "binary",
    })
    expect(byPath.get("big.txt")).toMatchObject({
      patch: null,
      omitted: "large",
    })
    const parts = files.filter((file) => file.path.startsWith("parts/"))
    expect(parts.map((file) => file.omitted)).toEqual([
      ...Array<null>(10).fill(null),
      "large",
    ])
    // A new file: every line is added, so its patch holds the new text.
    expect(parts[0]?.patch?.split("\n").length).toBe(2048 + 1)
  })
})

describe("the refs of a run", () => {
  // Bug: "the mirror keeps a ref for each run and for each pr.open call for
  // ever", so it grows with each run. Also: "the cleanup takes the approved
  // commit of a failed run that keeps its workspace, so its rerun of pr.open
  // fails".
  test("go for a run that keep does not name, and stay for one it does", async () => {
    const hub = github()
    const base = await hub.commit("one")
    const mirrors = localMirrors()
    const work = join(root, "agent")
    git(root, "clone", "--quiet", hub.bare, work)
    const imports = new Map<string, string>()
    for (const runId of ["ended", "kept"]) {
      await mirrors.prepare(run(runId))
      await mirrors.extra({ repository, runId, base }, "refs/heads/trunk")
      git(work, "reset", "--quiet", "--hard", base)
      await Bun.write(join(work, runId), runId)
      git(work, "add", runId)
      git(work, "commit", "--quiet", "-m", runId)
      const file = join(root, `${runId}.bundle`)
      git(work, "bundle", "create", "--quiet", file, `${base}..HEAD`)
      const received = await mirrors.receive(
        { repository, runId, callId: "call-1", base },
        await Bun.file(file).bytes(),
      )
      imports.set(runId, received.head)
    }
    const asked: string[][] = []

    const removed = await mirrors.forget(async (runIds) => {
      asked.push([...runIds].toSorted())
      return new Set(["kept"])
    })

    expect(asked).toEqual([["ended", "kept"]])
    expect(removed).toBe(4)
    const mirror = join(root, "mirrors", `${repository}.git`)
    expect(
      git(root, `--git-dir=${mirror}`, "for-each-ref", "--format=%(refname)")
        .split("\n")
        .toSorted(),
    ).toEqual([
      "refs/calls/kept/call-1",
      "refs/extra/kept/1",
      `refs/imports/kept/${imports.get("kept")}`,
      "refs/runs/kept",
    ])
    const kept = { repository, runId: "kept", base }
    expect(
      (await mirrors.imported(kept, imports.get("kept")!)).files.map(
        (file) => file.path,
      ),
    ).toEqual(["kept"])
    expect(
      await failureOf(
        mirrors.imported({ ...kept, runId: "ended" }, imports.get("ended")!),
      ),
    ).toContain("imported no commit")
  })
})

describe("an extra ref of a run", () => {
  // Bug: a run fetches another branch with repo.fetch_ref, merges it into
  // its own branch, and pr.open sends the commits of that branch. On a
  // repository that opens pull requests with no card, they land unseen.
  // A follow-up that copies the clone must refuse them too.
  test("comes into the clone, and pr.open refuses work that holds its commits", async () => {
    const hub = github()
    await hub.commit("base")
    const author = join(root, "author")
    git(author, "switch", "--quiet", "-c", "feature/cart")
    await Bun.write(join(author, "cart.txt"), "cart")
    git(author, "add", "cart.txt")
    git(author, "commit", "--quiet", "-m", "cart")
    git(author, "push", "--quiet", hub.bare, "feature/cart")
    const other = git(author, "rev-parse", "HEAD")
    const mirrors = localMirrors()
    const clone = await cloneRun(mirrors, "run-1")
    const key = { repository, runId: "run-1", base: clone.baseCommit }
    const bundle = async (callId: string) => {
      const file = join(clone.dir, `${callId}.bundle`)
      git(
        clone.repo,
        "bundle",
        "create",
        "--quiet",
        file,
        `${clone.baseCommit}..HEAD`,
      )
      return Bun.file(file).bytes()
    }

    expect(
      await failureOf(mirrors.extra(key, "refs/heads/no-such-branch")),
    ).toContain("has no refs/heads/no-such-branch")
    const extra = await mirrors.extra(key, "refs/heads/feature/cart")
    await extra.fetch(clone.sandbox, "refs/remotes/origin/feature/cart")
    expect(extra.commit).toBe(other)
    expect(git(clone.repo, "rev-parse", "origin/feature/cart")).toBe(other)

    await Bun.write(join(clone.repo, "mine.txt"), "mine")
    git(clone.repo, "add", "mine.txt")
    git(clone.repo, "commit", "--quiet", "-m", "mine")
    const own = await mirrors.receive(
      { ...key, callId: "call-1" },
      await bundle("call-1"),
    )
    expect(own.files.map((file) => file.path)).toEqual(["mine.txt"])

    git(clone.repo, "merge", "--quiet", "--no-edit", "origin/feature/cart")
    const merged = await bundle("call-2")
    const refused = await mirrors
      .receive({ ...key, callId: "call-2" }, merged)
      .then(
        () => undefined,
        (caught: unknown) => caught,
      )
    expect(refused).toBeInstanceOf(ToolError)
    expect((refused as Error).message).toContain(other)

    await mirrors.pin({
      ...run("run-2", clone.baseCommit),
      baseCommit: clone.baseCommit,
      extrasOf: "run-1",
    })
    expect(
      await failureOf(
        mirrors.receive({ ...key, runId: "run-2", callId: "call-1" }, merged),
      ),
    ).toContain(other)
  })

  // Bug: a branch of a few large files passes the object limit, and the
  // service read its whole bundle into memory before the byte limit, which
  // could take the service down with every live run. The refused ref also
  // kept its objects in the mirror until the sweep.
  //
  // The 17 MiB passes through git six times (add, push, receive, fetch, count,
  // bundle), so this test is slow by its own work and not by a hang. Measured
  // on 12 cores: 2.2s alone with zlib on, and 1.4s to 1.8s with it off. At a
  // load of 53 to 160 it took 3.7s to 4.5s with zlib off, and it timed out at
  // 5s in each of 10 runs with zlib on. The limit is over 4 times the slowest
  // run.
  test("over the byte limit is refused while it is read, and leaves no ref", async () => {
    const hub = github()
    await hub.commit("base")
    // Random bytes do not compress, so the bundle is over 16 MiB, and zlib
    // only costs time.
    git(hub.bare, "config", "core.compression", "0")
    const author = join(root, "author")
    git(author, "switch", "--quiet", "-c", "large")
    await Bun.write(
      join(author, "large.bin"),
      crypto.getRandomValues(new Uint8Array(17 * 1024 * 1024)),
    )
    git(author, "-c", "core.compression=0", "add", "large.bin")
    git(author, "commit", "--quiet", "-m", "large")
    git(
      author,
      "-c",
      "pack.compression=0",
      "push",
      "--quiet",
      hub.bare,
      "large",
    )
    const mirrors = localMirrors()
    const clone = await cloneRun(mirrors, "run-1")
    const key = { repository, runId: "run-1", base: clone.baseCommit }

    expect(await failureOf(mirrors.extra(key, "refs/heads/large"))).toContain(
      "more than 16777216 bytes",
    )
    const mirror = join(root, "mirrors", `${repository}.git`)
    expect(
      git(mirror, "for-each-ref", "--format=%(refname)", "refs/extra/"),
    ).toBe("")
  }, 20_000)
})

describe("the skills of a repository", () => {
  // Bug: "the menu shows a skill that the repository does not have, or a
  // hostile SKILL.md stalls the service" (interactive session spec 9).
  test("lists the name and the description of each SKILL.md at a commit, and leaves out the files that break a rule", async () => {
    const remote = github()
    const work = join(root, "author")
    const skill = (folder: string, text: string) =>
      Bun.write(join(work, ".claude/skills", folder, "SKILL.md"), text)
    await remote.commit("before the skills")
    await skill(
      "marker",
      "---\nname: marker\ndescription: >-\n  Gives the project\n  marker word.\n---\n\nThe body.\n",
    )
    // No name: the name of its folder.
    await skill("deploy-notes", "---\ndescription: Writes the notes.\n---\n")
    await skill(
      "huge",
      `---\nname: huge\ndescription: Too large.\n---\n${"x".repeat(64 * 1024)}`,
    )
    await skill("Bad_Name", "---\nname: Bad_Name\ndescription: Bad.\n---\n")
    // The name of a built-in command of `claude`.
    await skill("clear", "---\nname: clear\ndescription: Shadows.\n---\n")
    // Many aliases of aliases: a small file that grows without end.
    const bomb = ['a: &a ["x", "x", "x", "x", "x", "x", "x", "x", "x", "x"]']
    for (let level = 0; level < 9; level++) {
      const from = level === 0 ? "a" : `b${level - 1}`
      bomb.push(
        `b${level}: &b${level} [${Array(10).fill(`*${from}`).join(", ")}]`,
      )
    }
    await skill("bomb", `---\nname: bomb\n${bomb.join("\n")}\n---\n`)
    git(work, "add", "--all")
    const commit = await remote.commit("the skills")
    const mirrors = localMirrors()

    const head = await mirrors.head(repository)

    expect(head).toBe(commit)
    expect(await mirrors.skills(repository, head)).toEqual([
      { name: "deploy-notes", description: "Writes the notes." },
      { name: "marker", description: "Gives the project marker word." },
    ])
  })

  // Bug: for a base commit that the mirror no longer holds, the run skills
  // route answered 503 "could not be read", not 404 "gone".
  test("a commit the mirror does not hold is a missing commit", async () => {
    const remote = github()
    await remote.commit("one")
    const mirrors = localMirrors()
    await mirrors.head(repository)

    await expect(
      mirrors.skills(repository, "1".repeat(40)),
    ).rejects.toBeInstanceOf(MissingCommitError)
  })
})

describe("entries at a commit", () => {
  // Bug: "a link or a folder in .agents/ makes a valid .tiller/ profile
  // invalid", because the loader read the old folder to learn what is there.
  test("counts a folder and a link as entries, and a missing path as none", async () => {
    const remote = github()
    const work = join(root, "author")
    await Bun.write(join(work, ".agents/profile.json/x"), "x")
    Bun.spawnSync([
      "ln",
      "-s",
      "../notes.txt",
      join(work, ".agents/Containerfile"),
    ])
    git(work, "add", "--all")
    const commit = await remote.commit("the old folder")
    const mirrors = localMirrors()
    expect(await mirrors.head(repository)).toBe(commit)

    expect(
      await mirrors.exists(repository, commit, [
        ".agents/profile.json",
        ".agents/Containerfile",
        ".agents/profile.jsonc",
      ]),
    ).toEqual([true, true, false])
  })
})

describe("files at a commit", () => {
  // Bug: "the run profile page shows the target of a link, or a huge file
  // stalls the service, in place of the profile file" (run profile spec 3.2).
  test("gives the bytes of a plain file, null for no file, and refuses a link or a large file", async () => {
    const remote = github()
    const work = join(root, "author")
    await Bun.write(join(work, ".tiller/profile.jsonc"), '{ "version": 1 }\n')
    await Bun.write(join(work, ".tiller/big.txt"), "x".repeat(2048))
    Bun.spawnSync(["ln", "-s", "../notes.txt", join(work, ".tiller/link")])
    git(work, "add", "--all")
    const commit = await remote.commit("the profile")
    const mirrors = localMirrors()
    expect(await mirrors.head(repository)).toBe(commit)
    const read = async (path: string) =>
      (await mirrors.files(repository, commit, [path], { maxBytes: 1024 }))[0]

    const bytes = await read(".tiller/profile.jsonc")
    expect(new TextDecoder().decode(bytes ?? undefined)).toBe(
      '{ "version": 1 }\n',
    )
    expect(await read(".tiller/profile.json")).toBeNull()
    // One read of many files keeps the order of the paths.
    const both = await mirrors.files(
      repository,
      commit,
      [".tiller/profile.json", ".tiller/profile.jsonc"],
      { maxBytes: 1024 },
    )
    expect(both[0]).toBeNull()
    expect(new TextDecoder().decode(both[1] ?? undefined)).toBe(
      '{ "version": 1 }\n',
    )
    // A path is never a pattern.
    expect(await read(".tiller/*.jsonc")).toBeNull()
    await expect(read(".tiller/link")).rejects.toBeInstanceOf(
      UnreadableFileError,
    )
    await expect(read(".tiller/big.txt")).rejects.toBeInstanceOf(
      UnreadableFileError,
    )
    await expect(
      mirrors.files(repository, "1".repeat(40), [".tiller/profile.jsonc"], {
        maxBytes: 1024,
      }),
    ).rejects.toBeInstanceOf(MissingCommitError)
  })
})
