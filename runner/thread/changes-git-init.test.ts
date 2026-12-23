// The changes of a thread whose folder is in no repo, until someone runs
// `git init` in it: the list shows with no reopen of the thread.
import { afterEach, expect, test } from "bun:test"
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  watch,
  writeFileSync,
  type FSWatcher,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { makeChangesWatch, readChanges, type ChangesWatch } from "./changes"

const folders: string[] = []
const watches: ChangesWatch[] = []
const own: FSWatcher[] = []

afterEach(() => {
  for (const changes of watches.splice(0)) changes.stop()
  for (const watcher of own.splice(0)) watcher.close()
  for (const folder of folders.splice(0)) {
    rmSync(folder, { recursive: true, force: true })
  }
})

function git(cwd: string, ...args: string[]) {
  const run = Bun.spawnSync(["git", ...args], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
  })
  if (run.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")}: ${run.stderr.toString()}`)
  }
}

// macOS can send a file event late: up to about 5s was seen on a busy machine.
const EVENT_MS = 10_000

async function waitFor(check: () => boolean, what: string, ms = 3_000) {
  const deadline = Date.now() + ms
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`Timed out: ${what}`)
    await Bun.sleep(5)
  }
}

/**
 * Makes a new folder each 300ms until a watcher of the test sees it. Bun
 * gives each batch of file events to every watcher of the process at once,
 * and each new watcher starts its one stream again, so a change made before
 * this returns could be lost.
 */
async function alive(folder: string, seen: string[], name: string) {
  const deadline = Date.now() + EVENT_MS
  for (let n = 1; ; n++) {
    const dir = `${name}-${n}`
    mkdirSync(join(folder, dir))
    const next = Date.now() + 300
    while (!seen.includes(dir) && Date.now() < next) await Bun.sleep(5)
    if (seen.includes(dir)) return
    if (Date.now() > deadline) throw new Error(`Timed out: ${name}`)
  }
}

test("a git init in the folder of a thread shows its changes at once", async () => {
  const folder = mkdtempSync(join(tmpdir(), "runner-changes-init-"))
  folders.push(folder)
  writeFileSync(join(folder, "notes.txt"), "one\n")
  // Opened before the watch, so its stream start loses no event of the test.
  const seen: string[] = []
  own.push(
    watch(folder, { recursive: true }, (_event, name) => {
      if (name !== null) seen.push(String(name))
    }),
  )
  const changes = makeChangesWatch({
    folder: () => folder,
    changed: () => undefined,
    // No safety read in the test time, so only a watcher reads.
    timing: { debounceMs: 20, maxWaitMs: 200, safetyMs: 60_000 },
    read: (path) => readChanges(path),
  })
  watches.push(changes)
  const paths = () => {
    const now = changes.current()
    return now === null || now === "reading"
      ? []
      : now.uncommitted.files.map((file) => file.path)
  }

  changes.open()
  await waitFor(() => changes.current() === null, "no repo")
  await waitFor(() => changes.watching > 0, "the watcher of the folder")
  await alive(folder, seen, "before")

  git(folder, "init", "-q", "-b", "main")
  writeFileSync(join(folder, "new.txt"), "x\n")
  await waitFor(
    () => paths().includes("new.txt") && paths().includes("notes.txt"),
    "the new repo in the list",
    EVENT_MS,
  )
  expect(paths()).toEqual(["new.txt", "notes.txt"])

  // The watchers of the new repo run: an edit after it shows too.
  await alive(folder, seen, "after")
  writeFileSync(join(folder, "later.txt"), "y\n")
  await waitFor(
    () => paths().includes("later.txt"),
    "an edit in the new repo",
    EVENT_MS,
  )
  expect(paths()).toContain("later.txt")
}, 30_000)
