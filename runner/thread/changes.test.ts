// The tests of the changes of a place (thread protocol spec 5.3): each one
// reads a git repository of its own in a temp folder.
import { afterEach, describe, expect, jest, test } from "bun:test"
import { mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs"
import { mkdirSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { scheduler } from "node:timers/promises"

import {
  ChangesTimeout,
  makeChangesWatch,
  newChangesMemo,
  readChanges,
  type ChangesWatch,
} from "./changes"

import type { PlaceChanges } from "@jrnxf/agents/chat/protocol"

/** The work tree, the git folder and its refs. */
const WATCHERS = 3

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
  return run.stdout.toString().trim()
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

  // Review of PR 505: `git rm --cached` gave a "deleted" row with the
  // counts of the new file, and a "new" row of the same path.
  test("an untracked file that the index lost is one row in each view", async () => {
    const folder = repository()
    git(folder, "switch", "-q", "-c", "feature")
    writeFileSync(join(folder, "b.txt"), "gone\nback\n")
    git(folder, "commit", "-q", "-am", "one more line")
    git(folder, "rm", "-q", "--cached", "a.txt", "b.txt")
    writeFileSync(join(folder, "b.txt"), "gone\nback\nagain\n")

    const changes = await readChanges(folder)

    // a.txt has the lines of HEAD: no line changed. b.txt kept its old lines.
    expect(changes?.uncommitted.files).toEqual([
      { path: "a.txt", added: 0, removed: 0 },
      { path: "b.txt", added: 1, removed: 0 },
    ])
    expect(changes?.branch?.files).toEqual([
      { path: "a.txt", added: 0, removed: 0, uncommitted: true },
      { path: "b.txt", added: 2, removed: 0, uncommitted: true },
    ])
  })

  test("a file replacing a submodule with no local blob leaves other counts intact", async () => {
    const folder = repository()
    // A gitlink names a commit in another repository, not a local blob.
    const missing = "1".repeat(git(folder, "rev-parse", "HEAD").length)
    git(folder, "update-index", "--add", "--cacheinfo", `160000,${missing},lib`)
    git(folder, "commit", "-q", "-m", "add submodule")
    git(folder, "rm", "-q", "--cached", "lib")
    writeFileSync(join(folder, "lib"), "replacement\n")
    writeFileSync(join(folder, "a.txt"), "one\n")

    const changes = await readChanges(folder)

    expect(changes?.uncommitted.files).toEqual([
      { path: "a.txt", added: 0, removed: 1 },
      { path: "lib", added: 0, removed: 0, uncounted: true },
    ])
  })

  // Review of PR 505: 20 untracked files of 8MB took 2.2s and 447MB, in a
  // loop that held the event loop, past the 2s limit.
  test("large untracked files keep the limit and the event loop free", async () => {
    const folder = repository()
    // Six files of 7MB (42MB, past the 32MB budget) and one of 9MB.
    const line = "x".repeat(99) + "\n"
    const seven = Buffer.from(line.repeat(70_000))
    for (let i = 0; i < 6; i++)
      writeFileSync(join(folder, `big-${i}.txt`), seven)
    writeFileSync(join(folder, "huge.txt"), Buffer.alloc(9 * 1024 * 1024, 120))
    let gap = 0
    let last = performance.now()
    const tick = setInterval(() => {
      gap = Math.max(gap, performance.now() - last)
      last = performance.now()
    }, 2)
    const memo = newChangesMemo()

    const started = performance.now()
    const first = await readChanges(folder, { memo })
    const took = performance.now() - started
    const second = await readChanges(folder, { memo })
    clearInterval(tick)

    expect(took).toBeLessThan(2_000)
    expect(gap).toBeLessThan(150)
    const counted = (changes: typeof first) =>
      (changes?.uncommitted.files ?? []).filter((file) => file.added > 0)
    // The budget counts four files of 7MB in one read, the memo the rest
    // in the next. The 9MB file is never counted, and is not binary.
    expect(counted(first)).toHaveLength(4)
    expect(counted(second)).toHaveLength(6)
    expect(counted(second)[0]?.added).toBe(70_000)
    expect(
      second?.uncommitted.files.find((file) => file.path === "huge.txt"),
    ).toEqual({
      path: "huge.txt",
      added: 0,
      removed: 0,
      new: true,
      uncounted: true,
    })
  })

  // Review of PR 505: a stale local main won over origin/main, so the
  // branch view showed the commits that main had not pulled.
  test("the base is origin/main before a stale local main", async () => {
    const folder = repository()
    git(folder, "switch", "-q", "-c", "upstream")
    writeFileSync(join(folder, "up.txt"), "up\n")
    git(folder, "add", "up.txt")
    git(folder, "commit", "-q", "-m", "up")
    git(folder, "update-ref", "refs/remotes/origin/main", "HEAD")
    git(folder, "switch", "-q", "-c", "feature")
    writeFileSync(join(folder, "c.txt"), "c\n")

    const changes = await readChanges(folder)

    expect(changes?.branch?.base).toBe("origin/main")
    expect(changes?.branch?.files.map((file) => file.path)).toEqual(["c.txt"])
  })

  // Review of PR 505: a slow or failed read gave "no git", so the panel
  // lost its list. It must throw, and the watch keeps the last list.
  test("a read that fails or takes too long throws", async () => {
    const folder = repository()

    await expect(readChanges(folder, { limitMs: 1 })).rejects.toBeInstanceOf(
      ChangesTimeout,
    )
    await expect(readChanges(join(folder, "gone"))).rejects.toThrow()
  })

  test("a corrupt HEAD fails the read instead of listing every file as new", async () => {
    const folder = repository()
    const head = git(folder, "rev-parse", "HEAD")
    const object = join(
      folder,
      ".git",
      "objects",
      head.slice(0, 2),
      head.slice(2),
    )
    unlinkSync(object)
    writeFileSync(object, "corrupt")

    await expect(readChanges(folder)).rejects.toThrow()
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
      paths: () => {
        const now = watch.current()
        return now === null || now === "reading"
          ? []
          : now.uncommitted.files.map((file) => file.path)
      },
    }
  }

  /**
   * Under load, macOS can hold the file events of a process for about 5s or
   * drop them, and it can send the events of the setup of the repository
   * late, after newer ones. A wait for one event writes again until it
   * comes, for at most 10s.
   */
  const EVENTS_MS = 10_000

  /** Writes `file` again each 500ms until `done`. */
  async function writeUntil(file: string, done: () => boolean, what: string) {
    const deadline = Date.now() + EVENTS_MS
    for (let write = 1; !done(); write++) {
      if (Date.now() > deadline) throw new Error(`Timed out: ${what}`)
      writeFileSync(file, `write ${write}\n`)
      const next = Date.now() + 500
      while (!done() && Date.now() < next) await Bun.sleep(5)
    }
  }

  test("an edit outside a turn shows, and an ignored file reads nothing", async () => {
    const folder = repository()
    const w = watchOf(folder)
    // A second watcher of the place: each event comes to it in the same
    // batch as to the watch.
    const seen = new Set<string>()
    const { watch } = await import("node:fs")
    const events = watch(folder, { recursive: true }, (_event, name) => {
      if (name !== null) seen.add(String(name))
    })
    try {
      w.watch.open()
      await waitFor(() => w.watch.watching === WATCHERS, "the watchers")
      await w.watch.idle()
      expect(w.paths()).toEqual([])

      await writeUntil(
        join(folder, "a.txt"),
        () => w.paths().includes("a.txt"),
        "the edit in the list",
      )

      // A late event of the setup can read in one window. An ignored file
      // that reads adds a read to each window.
      mkdirSync(join(folder, "ignored"))
      const extra: number[] = []
      for (let window = 1; window <= 5 && !extra.includes(0); window++) {
        await w.watch.idle()
        const reads = w.reads()
        const file = join("ignored", `out-${window}.js`)
        await writeUntil(
          join(folder, file),
          () => seen.has(file),
          "the ignored file",
        )
        // The watch has the event too: idle waits out the ignore check.
        await w.watch.idle()
        extra.push(w.reads() - reads)
      }
      expect(extra).toContain(0)
    } finally {
      events.close()
    }
  }, 30_000)

  test("a commit reads again through the index", async () => {
    const folder = repository()
    writeFileSync(join(folder, "a.txt"), "edited\n")
    const w = watchOf(folder)
    w.watch.open()
    await waitFor(() => w.paths().includes("a.txt"), "the edit")
    await waitFor(() => w.watch.watching === WATCHERS, "the watchers")

    git(folder, "commit", "-q", "-am", "edit")

    await waitFor(() => w.paths().length === 0, "the list after the commit")
  })

  test("a reset --soft reads at once through the refs", async () => {
    const folder = repository()
    git(folder, "switch", "-q", "-c", "feature")
    writeFileSync(join(folder, "c.txt"), "c\n")
    git(folder, "add", "c.txt")
    git(folder, "commit", "-q", "-m", "c")
    const w = watchOf(folder)
    w.watch.open()
    await waitFor(() => w.watch.watching === WATCHERS, "the watchers")
    await w.watch.idle()
    expect(w.paths()).toEqual([])

    // It moves the branch ref only: no file of the tree, no index.
    git(folder, "reset", "-q", "--soft", "HEAD~1")

    await waitFor(() => w.paths().includes("c.txt"), "the list after the reset")
  })

  test("the last reader that leaves closes the watchers", async () => {
    const folder = repository()
    const w = watchOf(folder)
    w.watch.open()
    w.watch.open()
    await waitFor(() => w.watch.watching === WATCHERS, "the watchers")

    await w.watch.idle()
    expect(w.watch.current()).toEqual({ uncommitted: { files: [], more: 0 } })
    w.watch.leave()
    expect(w.watch.watching).toBe(WATCHERS)
    w.watch.leave()
    expect(w.watch.watching).toBe(0)
    // The list is cleared: the next reader waits for a new read.
    expect(w.watch.current()).toBe("reading")

    await w.watch.idle()
    const reads = w.reads()
    writeFileSync(join(folder, "a.txt"), "edited\n")
    await Bun.sleep(200)
    w.watch.toolResult()
    w.watch.turnEnded()
    expect(w.reads()).toBe(reads)
  })

  test("the first timeout keeps the skeleton until a retry finds the edit", async () => {
    const folder = repository()
    writeFileSync(join(folder, "a.txt"), "edited\n")
    let slow = true
    const watch = makeChangesWatch({
      folder: () => folder,
      changed: () => {},
      read: async (path) => {
        if (slow) throw new ChangesTimeout()
        return readChanges(path)
      },
    })
    watches.push(watch)
    watch.open()
    await watch.idle()
    expect(watch.current()).toBe("reading")

    slow = false
    watch.turnEnded()
    await watch.idle()
    expect(watch.current()).toMatchObject({
      uncommitted: { files: [{ path: "a.txt" }] },
    })
  })

  test("a safety read that times out doubles the very next wait", async () => {
    const folder = repository()
    const before = { uncommitted: { files: [], more: 0 } }
    const after = {
      uncommitted: {
        files: [{ path: "a.txt", added: 1, removed: 0 }],
        more: 0,
      },
    }
    let reads = 0
    const watch = makeChangesWatch({
      folder: () => folder,
      changed: () => {},
      read: async () => {
        reads++
        if (reads === 2) throw new ChangesTimeout()
        return reads === 1 ? before : after
      },
    })
    watches.push(watch)
    jest.useFakeTimers()
    try {
      watch.open()
      // Let the real git lookup finish without advancing the safety clock.
      const deadline = performance.now() + 3_000
      while (watch.watching !== WATCHERS) {
        if (performance.now() > deadline) throw new Error("No watchers")
        await scheduler.yield()
      }
      await watch.idle()
      jest.advanceTimersByTime(5_000)
      await watch.idle()
      jest.advanceTimersByTime(9_999)
      await watch.idle()
      expect(watch.current()).toEqual(before)
      jest.advanceTimersByTime(1)
      await watch.idle()
      expect(watch.current()).toEqual(after)
    } finally {
      watch.stop()
      jest.useRealTimers()
    }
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
