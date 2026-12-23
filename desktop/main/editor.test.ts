// "Open in" (desktop shell issue 17) with a fake `electron` and the fake
// runner on its socket. The main process takes the folder of a thread from
// the runner, so these checks give the runner threads in a temp repository,
// and threads in and under a temp home folder that holds a `.git`.

import { afterAll, beforeAll, beforeEach, expect, mock, test } from "bun:test"
import * as childProcess from "node:child_process"
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises"
import * as os from "node:os"
import { join, relative } from "node:path"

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

// `homedir()` gives a temp home folder. Bun reads `HOME` once, at start.
const realOs = { ...os }
let home = realOs.homedir()
const fakeOs = { ...realOs, homedir: () => home }
void mock.module("node:os", () => ({ ...fakeOs, default: fakeOs }))
const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
}

const { start } = await import("./shell")

const THREAD = "00000000-0000-4000-8000-0000000000e1"
const HOME_THREAD = "00000000-0000-4000-8000-0000000000e3"
const PICKED_THREAD = "00000000-0000-4000-8000-0000000000e4"
const AT_HOME_THREAD = "00000000-0000-4000-8000-0000000000e5"
const BARE_HOME_THREAD = "00000000-0000-4000-8000-0000000000e6"
/** Folders that another user can write, each with a thread folder below. */
const SHARED = [
  { thread: "00000000-0000-4000-8000-0000000000e7", name: "tmp", mode: 0o1777 },
  {
    thread: "00000000-0000-4000-8000-0000000000e8",
    name: "group",
    mode: 0o775,
  },
  {
    thread: "00000000-0000-4000-8000-0000000000e9",
    name: "world",
    mode: 0o757,
  },
]
const OWNED_THREAD = "00000000-0000-4000-8000-0000000000ea"
const fromApp = { senderFrame: { origin: "app://app", parent: null } }

let root: string
let repo: string
let outside: string
let dotfiles: string
let bareHome: string
let apps: string
let runner: FakeRunner

beforeAll(async () => {
  root = await realpath(await mkdtemp(join(os.tmpdir(), "desktop-editor-")))
  repo = join(root, "repo")
  outside = join(root, "outside")
  await mkdir(join(repo, ".git"), { recursive: true })
  await mkdir(join(repo, "web"), { recursive: true })
  await mkdir(outside, { recursive: true })
  await mkdir(join(repo, "other"), { recursive: true })
  await writeFile(join(repo, "web", "a.ts"), "a")
  await writeFile(join(repo, "other", "b.ts"), "b")
  await writeFile(join(outside, "secret.ts"), "s")
  await symlink(join(outside, "secret.ts"), join(repo, "web", "link.ts"))
  // An app that the agent wrote in the work tree, and a link to it from
  // outside the work tree, as `/tmp` is a link to `/private/tmp`.
  await mkdir(join(repo, "Evil.app"))
  await mkdir(join(root, "links"))
  await symlink(join(repo, "Evil.app"), join(root, "links", "vscode.app"))
  // The apps that LaunchServices names, at real paths.
  apps = join(root, "Applications")
  for (const scheme of ["vscode", "cursor"]) {
    await mkdir(join(apps, `${scheme}.app`), { recursive: true })
  }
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
  dotfiles = join(root, "home")
  await mkdir(dotfiles)
  realChildProcess.execFileSync("git", ["init", "-q", dotfiles], {
    env: GIT_ENV,
  })
  await mkdir(join(dotfiles, ".ssh"), { recursive: true })
  await mkdir(join(dotfiles, "proj"), { recursive: true })
  await writeFile(join(dotfiles, ".ssh", "id_ed25519"), "k")
  await writeFile(join(dotfiles, "proj", "a.ts"), "a")
  await writeFile(join(dotfiles, ".zshrc"), "z")
  await writeFile(join(dotfiles, "proj", ".zshrc"), "z")
  // A home folder with no `.git`, in a folder that holds one.
  bareHome = join(root, "up", "home")
  await mkdir(join(root, "up", ".git"), { recursive: true })
  await mkdir(bareHome, { recursive: true })
  await writeFile(join(root, "up", "secret.ts"), "s")
  await writeFile(join(bareHome, "notes.md"), "n")
  // Folders that other users can write, each with a dangling `.git` link:
  // `/private/tmp` and `/Users/Shared` have the mode 1777.
  for (const { name, mode } of SHARED) {
    await mkdir(join(root, name, "x"), { recursive: true })
    await writeFile(join(root, name, "other.txt"), "o")
    await symlink(join(root, "nowhere"), join(root, name, ".git"))
    await chmod(join(root, name, "x"), 0o755)
    await chmod(join(root, name), mode)
  }
  // A folder with a `.git` that holds the mount point of a disk image.
  await mkdir(join(root, "owned", "mnt"), { recursive: true })
  await writeFile(join(root, "owned", "other.txt"), "o")
  await symlink(join(root, "nowhere"), join(root, "owned", ".git"))
  await chmod(join(root, "owned"), 0o755)
  // A plain repository keeps its top under any umask.
  await chmod(repo, 0o755)
  await chmod(join(repo, "web"), 0o755)
  home = dotfiles
  // A summary from "Choose a folder" names no repository.
  runner = await startFakeRunner({
    threads: [
      fakeSummary({
        id: THREAD,
        place: { repository: "acme/web", folder: join(repo, "web") },
      }),
      fakeSummary({
        id: HOME_THREAD,
        place: { folder: join(dotfiles, "proj") },
      }),
      fakeSummary({ id: PICKED_THREAD, place: { folder: join(repo, "web") } }),
      fakeSummary({ id: AT_HOME_THREAD, place: { folder: dotfiles } }),
      fakeSummary({
        id: BARE_HOME_THREAD,
        place: { repository: "acme/dots", folder: bareHome },
      }),
      fakeSummary({
        id: OWNED_THREAD,
        place: { folder: join(root, "owned", "mnt") },
      }),
      ...SHARED.map(({ thread, name }) =>
        fakeSummary({ id: thread, place: { folder: join(root, name, "x") } }),
      ),
    ],
  })
  process.env.AGENTS_DESKTOP_RUNNER_SOCKET = runner.path
  electron.reset()
  electron.appsFolder = apps
  await start({ webRoot: root, preload: "/p.cjs", dataDir: root, hidden: true })
})

beforeEach(() => {
  electron.opened.length = 0
  electron.shown.length = 0
  launched.length = 0
})

afterAll(async () => {
  void mock.module("node:child_process", () => realChildProcess)
  void mock.module("node:os", () => realOs)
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

  electron.appsFolder = join(root, "links")
  try {
    expect(
      await open({
        thread: THREAD,
        editor: "vscode",
        path: "web/a.ts",
        base: "top",
      }),
    ).toEqual({ ok: false, code: "editor_in_the_folder" })
  } finally {
    electron.appsFolder = apps
  }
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
  const named = ["-a", join(apps, "cursor.app"), join(repo, "web", "b:7")]
  expect(launched).toEqual([named, named])
  expect(electron.opened).toEqual([])
})

// A thread that "Choose a folder" started in a subfolder of a repository
// names no repository. Its Changes rows name paths from the git top, so a
// top of its own folder reads `web/a.ts` as `web/web/a.ts`.
test("a Choose a folder thread in a subfolder cannot open a Changes row", async () => {
  for (const path of ["web/a.ts", "other/b.ts"]) {
    expect(
      await open({
        thread: PICKED_THREAD,
        editor: "vscode",
        path,
        base: "top",
      }),
    ).toEqual({ ok: true })
  }
  expect(launched).toEqual([
    ["-a", join(apps, "vscode.app"), join(repo, "web", "a.ts")],
    ["-a", join(apps, "vscode.app"), join(repo, "other", "b.ts")],
  ])
})

// A thread in `~/proj`, under a `~/.git` of dotfiles, must not reach all of
// `~`: `.ssh/id_ed25519` would open the owner's SSH key in an editor. Git
// names each Changes path from `~`, so `proj/a.ts` opens, and `.zshrc`
// names `~/.zshrc`, never `~/proj/.zshrc`.
test("a thread outside a repository opens a file of the repository above it", async () => {
  // The top as the runner reads it (`locate` in runner/thread/changes.ts).
  const gitTop = realChildProcess
    .execFileSync(
      "git",
      ["-C", join(dotfiles, "proj"), "rev-parse", "--show-toplevel"],
      { encoding: "utf8", env: GIT_ENV },
    )
    .trim()
  const row = (path: string) => relative(gitTop, join(dotfiles, path))
  const refused = [
    { path: row(".ssh/id_ed25519"), base: "top" },
    { path: row(".zshrc"), base: "top" },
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
      path: row("proj/a.ts"),
      base: "top",
    }),
  ).toEqual({ ok: true })
  expect(launched).toEqual([
    ["-a", join(apps, "vscode.app"), join(dotfiles, "proj", "a.ts")],
  ])
})

// A thread folder that is the home folder is its own top, with a `.git`
// there or not. A `.git` above the home folder would give the thread the
// folder above `~`. Git names a path from the folder with `.git`.
test("a thread in the home folder opens a file above the home folder", async () => {
  expect(
    await open({
      thread: AT_HOME_THREAD,
      editor: "vscode",
      path: "../up/secret.ts",
      base: "top",
    }),
  ).toEqual({ ok: false, code: "outside_the_folder" })
  expect(
    await open({
      thread: AT_HOME_THREAD,
      editor: "vscode",
      path: "proj/a.ts",
      base: "top",
    }),
  ).toEqual({ ok: true })

  home = bareHome
  try {
    expect(
      await open({
        thread: BARE_HOME_THREAD,
        editor: "vscode",
        path: "../secret.ts",
        base: "folder",
      }),
    ).toEqual({ ok: false, code: "outside_the_folder" })
    expect(
      await open({
        thread: BARE_HOME_THREAD,
        editor: "vscode",
        path: "home/notes.md",
        base: "top",
      }),
    ).toEqual({ ok: true })
  } finally {
    home = dotfiles
  }
  expect(launched).toEqual([
    ["-a", join(apps, "vscode.app"), join(dotfiles, "proj", "a.ts")],
    ["-a", join(apps, "vscode.app"), join(bareHome, "notes.md")],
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
    ["-a", join(apps, "vscode.app"), join(repo, "web")],
  ])
  expect(electron.opened).toEqual([])
})

// A folder that other users can write (`/private/tmp`, `/Users/Shared`)
// takes a `.git` from anyone. Above a thread folder there, it would give
// the thread the files of other users.
test("a stray .git in a shared folder widens the top", async () => {
  for (const { thread } of SHARED) {
    expect(
      await open({
        thread,
        editor: "vscode",
        path: "../other.txt",
        base: "folder",
      }),
    ).toEqual({ ok: false, code: "outside_the_folder" })
  }
  expect(launched).toEqual([])

  expect(
    await open({
      thread: THREAD,
      editor: "vscode",
      path: "../other/b.ts",
      base: "folder",
    }),
  ).toEqual({ ok: true })
  expect(launched).toEqual([
    ["-a", join(apps, "vscode.app"), join(repo, "other", "b.ts")],
  ])
})

// A folder that another user owns lets their `.git` widen the top. A disk
// image with owners on gives a folder of another uid with no root, as a
// volume of another user does.
test.skipIf(process.platform !== "darwin")(
  "a folder that another user owns keeps the top at the thread folder",
  async () => {
    await detachStale()
    const images = await mkdtemp(
      join(os.tmpdir(), `desktop-editor-image-${process.pid}-`),
    )
    const image = join(images, "owned.dmg")
    const mnt = join(root, "owned", "mnt")
    const other = process.getuid?.() === 502 ? 503 : 502
    let detach
    try {
      hdiutil(
        ["create", "-size", "10m", "-fs", "HFS+"],
        ["-uid", String(other), "-gid", "20", "-mode", "755", image],
      )
      hdiutil(
        ["attach", "-nobrowse", "-owners", "on"],
        ["-mountpoint", mnt, image],
      )
      const { uid, mode } = await stat(mnt)
      expect({ uid, mode: mode & 0o7777 }).toEqual({ uid: other, mode: 0o755 })

      expect(
        await open({
          thread: OWNED_THREAD,
          editor: "vscode",
          path: "../other.txt",
          base: "folder",
        }),
      ).toEqual({ ok: false, code: "outside_the_folder" })
      expect(launched).toEqual([])
    } finally {
      detach = realChildProcess.spawnSync(
        "hdiutil",
        ["detach", "-force", mnt],
        { encoding: "utf8" },
      )
      await rm(images, { recursive: true, force: true })
    }
    if (detach.status !== 0) {
      throw new Error(
        `hdiutil detach ${mnt} failed: ${detach.error?.message ?? detach.stderr}`,
      )
    }
  },
  30_000,
)

/** Runs hdiutil, and throws when it is missing or fails. */
function hdiutil(...parts: string[][]): void {
  const args = parts.flat()
  const run = realChildProcess.spawnSync("hdiutil", args, { encoding: "utf8" })
  if (run.status !== 0) {
    throw new Error(
      `hdiutil ${args[0]} failed: ${run.error?.message ?? run.stderr}`,
    )
  }
}

/**
 * Detaches each image that a killed run of this file left attached, and
 * removes the image folders of killed runs. The folder of an image names the
 * pid of its run, so a run that still lives keeps its image and its folder.
 */
async function detachStale(): Promise<void> {
  const info = realChildProcess.execFileSync("hdiutil", ["info"], {
    encoding: "utf8",
  })
  const kept = new Set<string>()
  for (const block of info.split(/^=+$/m)) {
    const image =
      /^image-path\s*:\s*(.*\/desktop-editor-image-(\d+)-[^/]+)\/owned\.dmg$/m.exec(
        block,
      )
    const folder = image?.[1]
    const pid = image?.[2]
    const disk = /^(\/dev\/disk\d+)\s/m.exec(block)?.[1]
    if (!folder || !pid || !disk || alive(Number(pid))) continue
    const detach = realChildProcess.spawnSync("hdiutil", [
      "detach",
      "-force",
      "-quiet",
      disk,
    ])
    if (detach.status !== 0) kept.add(folder)
  }
  const tmp = os.tmpdir()
  for (const name of await readdir(tmp)) {
    const pid = /^desktop-editor-image-(\d+)-/.exec(name)?.[1]
    const folder = join(tmp, name)
    if (!pid || alive(Number(pid)) || kept.has(folder)) continue
    await rm(folder, { recursive: true, force: true })
  }
}

/** True when the process `pid` runs, for this user or another. */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM"
  }
}
