// "Open in" (desktop shell issue 17) with a fake `electron` and the fake
// runner on its socket. The main process takes the folder of a thread from
// the runner, so these checks give the runner a thread in a temp
// repository, and a thread in a plain folder under a home folder that holds
// a `.git`.

import { afterAll, beforeAll, beforeEach, expect, mock, test } from "bun:test"
import * as childProcess from "node:child_process"
import {
  mkdir,
  mkdtemp,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { installElectron } from "../test/electron-mock"
import {
  fakeSummary,
  startFakeRunner,
  type FakeRunner,
} from "../test/fake-runner"

const electron = installElectron()

// `execFile` for `/usr/bin/open` records its arguments and starts no app,
// so no check can open an editor on the Mac. Each other program runs. The
// real module comes back after this file.
const realChildProcess = { ...childProcess }
/** The arguments of each `/usr/bin/open` run, such as `-a <app> <path>`. */
const launched: string[][] = []
type Done = (error: Error | null, stdout: string, stderr: string) => void
function execFile(
  file: string,
  args: readonly string[],
  options: object,
  done: Done,
): unknown {
  if (file !== "/usr/bin/open") {
    return realChildProcess.execFile(file, args, options, done)
  }
  launched.push([...args])
  queueMicrotask(() => done(null, "", ""))
  return undefined
}
void mock.module("node:child_process", () => ({
  ...realChildProcess,
  execFile,
  default: { ...realChildProcess, execFile },
}))

const { start } = await import("./shell")

const THREAD = "00000000-0000-4000-8000-0000000000e1"
const HOME_THREAD = "00000000-0000-4000-8000-0000000000e3"
const fromApp = { senderFrame: { origin: "app://app", parent: null } }

let root: string
let repo: string
let outside: string
let home: string
let runner: FakeRunner

beforeAll(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "desktop-editor-")))
  repo = join(root, "repo")
  outside = join(root, "outside")
  await mkdir(join(repo, ".git"), { recursive: true })
  await mkdir(join(repo, "web"), { recursive: true })
  await mkdir(outside, { recursive: true })
  await writeFile(join(repo, "web", "a.ts"), "a")
  await writeFile(join(outside, "secret.ts"), "s")
  await symlink(join(outside, "secret.ts"), join(repo, "web", "link.ts"))
  for (const name of [
    "a#b",
    "c?d",
    "e%20f",
    "g h",
    "b:7",
    "run.command",
    "x.code-workspace",
  ]) {
    await writeFile(join(repo, "web", name), name)
  }
  // A home folder that is a dotfiles repository, with a plain folder in it.
  home = join(root, "home")
  await mkdir(join(home, ".git"), { recursive: true })
  await mkdir(join(home, ".ssh"), { recursive: true })
  await mkdir(join(home, "proj"), { recursive: true })
  await writeFile(join(home, ".ssh", "id_ed25519"), "k")
  await writeFile(join(home, "proj", "a.ts"), "a")
  // One thread works in a folder under the top of the repository. The other
  // works in the plain folder, so its summary names no repository.
  runner = await startFakeRunner({
    threads: [
      fakeSummary({
        id: THREAD,
        place: { repository: "acme/web", folder: join(repo, "web") },
      }),
      fakeSummary({ id: HOME_THREAD, place: { folder: join(home, "proj") } }),
    ],
  })
  process.env.AGENTS_DESKTOP_RUNNER_SOCKET = runner.path
  await start({ webRoot: root, preload: "/p.cjs", dataDir: root, hidden: true })
})

beforeEach(() => {
  electron.opened.length = 0
  electron.shown.length = 0
  launched.length = 0
})

afterAll(async () => {
  void mock.module("node:child_process", () => realChildProcess)
  delete process.env.AGENTS_DESKTOP_RUNNER_SOCKET
  await runner.stop()
  await rm(root, { recursive: true, force: true })
})

function open(request: Record<string, unknown>): Promise<unknown> {
  const handler = electron.handlers.get("shell:openInEditor")
  if (handler === undefined) throw new Error("No openInEditor handler")
  return Promise.resolve(handler(fromApp, request))
}

// The agent writes the files of its repository, and the window shows paths
// that the agent wrote. A path out of the work tree would open, in an
// editor, a file of the owner that the thread has no part in; a thread of
// another runner has a folder that is not on this Mac; and Finder must
// show a script, never run it.
test("an open call opens a file outside the thread's work tree", async () => {
  const refused = [
    { editor: "vscode", path: "../outside/secret.ts", base: "top" },
    { editor: "vscode", path: "../../outside/secret.ts", base: "folder" },
    { editor: "vscode", path: join(outside, "secret.ts") },
    { editor: "vscode", path: "link.ts", base: "folder" },
    { editor: "finder", path: join(outside, "secret.ts") },
  ]
  for (const request of refused) {
    expect(await open({ thread: THREAD, ...request })).toMatchObject({
      ok: false,
      code: "outside_the_folder",
    })
  }
  expect(
    await open({
      thread: "00000000-0000-4000-8000-0000000000e2",
      editor: "vscode",
    }),
  ).toEqual({ ok: false, code: "thread_not_here" })
  expect(electron.opened).toEqual([])
  expect(electron.shown).toEqual([])
  expect(launched).toEqual([])

  expect(
    await open({
      thread: THREAD,
      editor: "finder",
      path: "web/run.command",
      base: "top",
    }),
  ).toEqual({ ok: true })
  expect(electron.shown).toEqual([join(repo, "web", "run.command")])
  expect(electron.opened).toEqual([])
  expect(launched).toEqual([])

  expect(
    await open({
      thread: THREAD,
      editor: "vscode",
      path: "web/a.ts",
      base: "top",
      line: 12,
    }),
  ).toEqual({ ok: true })
  expect(electron.opened).toEqual([
    `vscode://file${join(repo, "web", "a.ts")}:12`,
  ])
})

// A `#`, a `?` or a `%` that stays raw in the URL ends the path there, or
// changes it, so the editor opens another file, or a file that is not there.
// VS Code reads `b%3A7` back as `b:7`, then takes the 7 as a line, so the
// file `b:7` must open with `open -a`, never by its URL.
test("an editor URL opens another file than the one named", async () => {
  const names = ["a#b", "c?d", "e%20f", "g h"]
  for (const name of names) {
    expect(
      await open({
        thread: THREAD,
        editor: "cursor",
        path: name,
        base: "folder",
        line: 3,
      }),
    ).toEqual({ ok: true })
  }
  const paths = electron.opened.map((url) => {
    const parsed = new URL(url)
    expect(parsed.protocol).toBe("cursor:")
    expect(parsed.host).toBe("file")
    expect(parsed.pathname.endsWith(":3")).toBe(true)
    return decodeURIComponent(parsed.pathname.slice(0, -":3".length))
  })
  expect(paths).toEqual(names.map((name) => join(repo, "web", name)))

  electron.opened.length = 0
  for (const line of [undefined, 3]) {
    expect(
      await open({
        thread: THREAD,
        editor: "cursor",
        path: "b:7",
        base: "folder",
        line,
      }),
    ).toEqual({ ok: true })
  }
  const named = ["-a", "/Applications/cursor.app", join(repo, "web", "b:7")]
  expect(launched).toEqual([named, named])
  expect(electron.opened).toEqual([])
})

// A thread in `~/proj` with no repository, under a `~/.git` of dotfiles,
// must not reach all of `~`: `../.ssh/id_ed25519` would open the owner's
// SSH key in an editor.
test("a thread outside a repository opens a file of the repository above it", async () => {
  const refused = [
    { path: "../.ssh/id_ed25519", base: "top" },
    { path: "../.ssh/id_ed25519", base: "folder" },
    { path: "..", base: "top" },
  ]
  for (const request of refused) {
    expect(
      await open({ thread: HOME_THREAD, editor: "vscode", ...request }),
    ).toEqual({ ok: false, code: "outside_the_folder" })
  }
  expect(launched).toEqual([])

  expect(
    await open({
      thread: HOME_THREAD,
      editor: "vscode",
      path: "a.ts",
      base: "top",
    }),
  ).toEqual({ ok: true })
  expect(launched).toEqual([
    ["-a", "/Applications/vscode.app", join(home, "proj", "a.ts")],
  ])
})

// A folder or a `.code-workspace` file opens in VS Code as a workspace,
// with its tasks and settings. A link in a message names any path, so only
// "Open" of the top bar, with no path, may open a folder.
test("a link opens a folder or a workspace file as a workspace", async () => {
  const refused = [
    { path: "web", base: "top", code: "not_a_file" },
    { path: ".", base: "folder", code: "not_a_file" },
    { path: "x.code-workspace", base: "folder", code: "workspace_file" },
  ]
  for (const { code, ...request } of refused) {
    expect(
      await open({ thread: THREAD, editor: "vscode", ...request }),
    ).toEqual({ ok: false, code })
  }
  expect(launched).toEqual([])
  expect(electron.opened).toEqual([])

  expect(await open({ thread: THREAD, editor: "vscode" })).toEqual({ ok: true })
  expect(launched).toEqual([
    ["-a", "/Applications/vscode.app", join(repo, "web")],
  ])
  expect(electron.opened).toEqual([])
})
