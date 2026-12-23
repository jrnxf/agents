// "Open in" (desktop shell issue 17) with a fake `electron` and the fake
// runner on its socket. The main process takes the folder of a thread from
// the runner, so these checks give the runner a thread in a temp repository.

import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test"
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
const { start } = await import("./shell")

const THREAD = "00000000-0000-4000-8000-0000000000e1"
const fromApp = { senderFrame: { origin: "app://app", parent: null } }

let root: string
let repo: string
let outside: string
let runner: FakeRunner

beforeAll(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "desktop-editor-")))
  repo = join(root, "repo")
  outside = join(root, "outside")
  await mkdir(join(repo, ".git"), { recursive: true })
  await mkdir(join(repo, "web"), { recursive: true })
  await mkdir(join(repo, "X.app"), { recursive: true })
  await mkdir(outside, { recursive: true })
  await writeFile(join(repo, "web", "a.ts"), "a")
  await writeFile(join(outside, "secret.ts"), "s")
  await symlink(join(outside, "secret.ts"), join(repo, "web", "link.ts"))
  for (const name of ["a#b", "c?d", "e%20f", "g h"]) {
    await writeFile(join(repo, "web", name), name)
  }
  // The thread works in a folder under the top of the repository.
  runner = await startFakeRunner({
    threads: [
      fakeSummary({ id: THREAD, place: { folder: join(repo, "web") } }),
    ],
  })
  process.env.AGENTS_DESKTOP_RUNNER_SOCKET = runner.path
  await start({ webRoot: root, preload: "/p.cjs", dataDir: root, hidden: true })
})

beforeEach(() => {
  electron.opened.length = 0
  electron.shown.length = 0
})

afterAll(async () => {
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
// show a folder named like an app, never start it.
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

  expect(
    await open({
      thread: THREAD,
      editor: "finder",
      path: "X.app",
      base: "top",
    }),
  ).toEqual({ ok: true })
  expect(electron.shown).toEqual([join(repo, "X.app")])
  expect(electron.opened).toEqual([])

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
test("an editor URL opens another file than the one named", async () => {
  const names = ["a#b", "c?d", "e%20f", "g h"]
  for (const name of names) {
    expect(
      await open({
        thread: THREAD,
        editor: "cursor",
        path: name,
        base: "folder",
      }),
    ).toEqual({ ok: true })
  }
  const paths = electron.opened.map((url) => {
    const parsed = new URL(url)
    expect(parsed.protocol).toBe("cursor:")
    expect(parsed.host).toBe("file")
    return decodeURIComponent(parsed.pathname)
  })
  expect(paths).toEqual(names.map((name) => join(repo, "web", name)))
})
