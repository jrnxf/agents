// The tests of the changes of a place (thread protocol spec 5.3): each one
// reads a git repository of its own in a temp folder.
import { afterEach, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs"
import { mkdirSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { makeChangesWatch, readChanges, type ChangesWatch } from "./changes"

import type { PlaceChanges } from "@jrnxf/agents/chat/protocol"

const folders: string[] = []
const watches: ChangesWatch[] = []

afterEach(() => {
  for (const watch of watches.splice(0)) watch.stop()
  for (const folder of folders.splice(0)) {
    rmSync(folder, { recursive: true, force: true })
  }
})

function git(cwd: string, ...args: string[]) {
  const run = Bun.spawnSync(
    ["git", "-c", "user.name=t", "-c", "user.email=t@example.com", ...args],
    { cwd, stdout: "pipe", stderr: "pipe" },
  )
  if (run.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")}: ${run.stderr.toString()}`)
  }
}

/** A repository on main with one commit of `a.txt` (2 lines) and `b.txt`. */
function repository(): string {
  const folder = mkdtempSync(join(tmpdir(), "runner-changes-"))
  folders.push(folder)
  git(folder, "init", "-q", "-b", "main")
  writeFileSync(join(folder, "a.txt"), "one\ntwo\n")
  writeFileSync(join(folder, "b.txt"), "gone\n")
  writeFileSync(join(folder, ".gitignore"), "ignored/\n")
  git(folder, "add", "-A")
  git(folder, "commit", "-q", "-m", "start")
  return folder
}

async function waitFor(check: () => boolean, what: string) {
  const deadline = Date.now() + 3_000
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`Timed out: ${what}`)
    await Bun.sleep(5)
  }
}

describe("readChanges", () => {
  test("lists an edit, a new file and a delete against HEAD", async () => {
    const folder = repository()
    writeFileSync(join(folder, "a.txt"), "one\nTWO\nthree\n")
    writeFileSync(join(folder, "new.txt"), "x\ny")
    unlinkSync(join(folder, "b.txt"))

    const changes = await readChanges(folder)

    expect(changes).toEqual({
      uncommitted: {
        files: [
          { path: "a.txt", added: 2, removed: 1 },
          { path: "b.txt", added: 0, removed: 1, deleted: true },
          { path: "new.txt", added: 2, removed: 0, new: true },
        ],
        more: 0,
      },
    })
  })

  test("after a commit, the branch view keeps the file and the uncommitted view empties", async () => {
    const folder = repository()
    git(folder, "switch", "-q", "-c", "feature")
    writeFileSync(join(folder, "c.txt"), "c\n")
    git(folder, "add", "c.txt")
    git(folder, "commit", "-q", "-m", "c")
    writeFileSync(join(folder, "a.txt"), "one\ntwo\nmore\n")

    const before = await readChanges(folder)
    expect(before?.branch).toEqual({
      base: "main",
      files: [
        { path: "a.txt", added: 1, removed: 0, uncommitted: true },
        { path: "c.txt", added: 1, removed: 0, new: true },
      ],
      more: 0,
    })

    git(folder, "commit", "-q", "-am", "a")
    const after = await readChanges(folder)

    expect(after).toEqual({
      uncommitted: { files: [], more: 0 },
      branch: {
        base: "main",
        files: [
          { path: "a.txt", added: 1, removed: 0 },
          { path: "c.txt", added: 1, removed: 0, new: true },
        ],
        more: 0,
      },
    })
  })

  test("a branch with no base branch has the uncommitted view only", async () => {
    const folder = repository()
    // On main itself, with no remote, nothing else is a base.
    writeFileSync(join(folder, "a.txt"), "one\n")

    const changes = await readChanges(folder)

    expect(changes).toEqual({
      uncommitted: {
        files: [{ path: "a.txt", added: 0, removed: 1 }],
        more: 0,
      },
    })
  })

  test("a folder with no git gives no changes", async () => {
    const folder = mkdtempSync(join(tmpdir(), "runner-changes-none-"))
    folders.push(folder)
    writeFileSync(join(folder, "a.txt"), "a\n")

    expect(await readChanges(folder)).toBeNull()
  })
})

describe("the watch", () => {
  /** A watch of `folder` that counts its reads. */
  function watchOf(folder: string) {
    let reads = 0
    let changed = 0
    const watch = makeChangesWatch({
      folder: () => folder,
      changed: () => changed++,
      // No safety read in the test time, so only the watcher reads.
      timing: { debounceMs: 20, maxWaitMs: 200, safetyMs: 60_000 },
      read: (path) => {
        reads++
        return readChanges(path)
      },
    })
    watches.push(watch)
    return {
      watch,
      reads: () => reads,
      changed: () => changed,
      paths: () =>
        (watch.current()?.uncommitted.files ?? []).map((file) => file.path),
    }
  }

  test("an edit outside a turn shows, and an ignored file reads nothing", async () => {
    const folder = repository()
    const w = watchOf(folder)
    w.watch.open()
    await waitFor(() => w.watch.watching === 2, "the watchers")
    await w.watch.idle()
    expect(w.paths()).toEqual([])

    writeFileSync(join(folder, "a.txt"), "edited by the owner\n")
    await waitFor(() => w.paths().includes("a.txt"), "the edit in the list")

    await w.watch.idle()
    const reads = w.reads()
    mkdirSync(join(folder, "ignored"))
    writeFileSync(join(folder, "ignored", "out.js"), "x\n")
    // Longer than the debounce and the ignore check.
    await Bun.sleep(400)
    expect(w.reads()).toBe(reads)
  })

  test("a commit reads again through the index", async () => {
    const folder = repository()
    writeFileSync(join(folder, "a.txt"), "edited\n")
    const w = watchOf(folder)
    w.watch.open()
    await waitFor(() => w.paths().includes("a.txt"), "the edit")
    await waitFor(() => w.watch.watching === 2, "the watchers")

    git(folder, "commit", "-q", "-am", "edit")

    await waitFor(() => w.paths().length === 0, "the list after the commit")
  })

  test("the last reader that leaves closes the watchers", async () => {
    const folder = repository()
    const w = watchOf(folder)
    w.watch.open()
    w.watch.open()
    await waitFor(() => w.watch.watching === 2, "the watchers")

    w.watch.leave()
    expect(w.watch.watching).toBe(2)
    w.watch.leave()
    expect(w.watch.watching).toBe(0)

    await w.watch.idle()
    const reads = w.reads()
    writeFileSync(join(folder, "a.txt"), "edited\n")
    await Bun.sleep(200)
    w.watch.toolResult()
    w.watch.turnEnded()
    expect(w.reads()).toBe(reads)
  })

  test("reads never overlap, and an unchanged list calls nothing", async () => {
    let running = 0
    let most = 0
    let reads = 0
    const list: PlaceChanges = { uncommitted: { files: [], more: 0 } }
    let changed = 0
    const watch = makeChangesWatch({
      folder: () => "/nowhere",
      changed: () => changed++,
      read: async () => {
        reads++
        running++
        most = Math.max(most, running)
        await Bun.sleep(10)
        running--
        return list
      },
    })
    watches.push(watch)
    watch.open()
    watch.turnEnded()
    watch.turnEnded()
    watch.turnEnded()
    await watch.idle()

    expect(most).toBe(1)
    // The first read, then one more for the asks that came during it.
    expect(reads).toBe(2)
    expect(changed).toBe(1)
  })
})
