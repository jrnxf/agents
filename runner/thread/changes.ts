// The changes of the place of a thread (thread protocol spec 5.3): the
// runner reads the git work tree of the place, and the `session` frame
// carries the list in its optional `changes` field. Nothing of it goes in
// the log.
//
// The read never holds a turn. It runs beside the lane of the host, has a
// time limit, never overlaps another read of the same place, and the host
// sends a new frame only when the list changed. It reads only while a
// reader has the stream open: when a reader opens it, after a tool result
// (at most once in 500ms), at each turn end, at a change in the work tree,
// `HEAD` or the index (a file watcher, about 200ms after the last change),
// and every 5s as a safety net. With no reader open, no watcher and no
// timer runs.
//
// The watcher is `fs.watch` of Node, as Bun gives it, in recursive mode: on
// macOS one FSEvents stream covers the whole tree, with no handle per
// folder, and it needs no native module in the compiled runner. Paths that
// git ignores (`node_modules`, build output) and the inside of `.git` start
// no read: `HEAD` and the index start one through a watcher of the git
// folder, which is outside the work tree in a linked worktree.
import {
  PLACE_FILES_CAP,
  type PlaceChanges,
  type PlaceFile,
} from "@jrnxf/agents/chat/protocol"
import { watch, type FSWatcher } from "node:fs"
import { lstat, open } from "node:fs/promises"
import { join } from "node:path"

/** The time limit of one read, in ms. */
export const CHANGES_LIMIT_MS = 2_000

/** A new file larger than this gets no line counts, in bytes. */
const COUNT_LIMIT_BYTES = 8 * 1024 * 1024

/** The tree of no file: what a repository with no commit compares against. */
const EMPTY_TREE_ARGS = ["hash-object", "-t", "tree", "/dev/null"]

/** The work tree of a place, and the folder of its git data. */
export type GitPlace = { top: string; gitDir: string }

/** Runs git, and gives its output. A failure gives a code that is not 0. */
async function git(
  cwd: string,
  args: readonly string[],
  signal: AbortSignal,
  input?: string,
): Promise<{ code: number; out: string }> {
  const child = Bun.spawn(["git", ...args], {
    cwd,
    signal,
    stdin: input === undefined ? "ignore" : "pipe",
    stdout: "pipe",
    stderr: "ignore",
    env: {
      ...process.env,
      // A read takes no lock of the index, so it never stops a git command
      // of the agent or of the owner.
      GIT_OPTIONAL_LOCKS: "0",
      LC_ALL: "C",
    },
  })
  if (input !== undefined && child.stdin !== undefined) {
    void child.stdin.write(input)
    void child.stdin.end()
  }
  const [out, code] = await Promise.all([
    new Response(child.stdout).text(),
    child.exited,
  ])
  if (signal.aborted) throw new Error("The read of the changes took too long.")
  return { code, out }
}

/** The work tree and the git folder of a folder, or null for no git. */
export async function locate(
  folder: string,
  signal: AbortSignal = AbortSignal.timeout(CHANGES_LIMIT_MS),
): Promise<GitPlace | null> {
  const found = await git(
    folder,
    ["rev-parse", "--show-toplevel", "--absolute-git-dir"],
    signal,
  ).catch(() => null)
  if (found === null || found.code !== 0) return null
  const [top, gitDir] = found.out.split("\n")
  if (top === undefined || top === "" || gitDir === undefined) return null
  return { top, gitDir }
}

/** One record of `git diff --raw --numstat -z`, by path. */
type DiffFile = Omit<PlaceFile, "uncommitted">

/**
 * Reads the output of `git diff --raw --numstat -z --no-renames`: the raw
 * records (`:<modes> <ids> <status>`, then the path) give the marks, and the
 * numstat records (`<added>\t<removed>\t<path>`) give the counts.
 */
export function parseDiff(out: string): Map<string, DiffFile> {
  const files = new Map<string, DiffFile>()
  const parts = out.split("\0")
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i] ?? ""
    if (part === "") continue
    if (part.startsWith(":")) {
      const path = parts[++i] ?? ""
      const status = part.slice(part.lastIndexOf(" ") + 1)
      const file = files.get(path) ?? { path, added: 0, removed: 0 }
      if (status === "A") file.new = true
      if (status === "D") file.deleted = true
      files.set(path, file)
      continue
    }
    const [added = "", removed = "", ...rest] = part.split("\t")
    const path = rest.join("\t")
    const file = files.get(path) ?? { path, added: 0, removed: 0 }
    if (added === "-" || removed === "-") {
      file.binary = true
    } else {
      file.added = Number(added)
      file.removed = Number(removed)
    }
    files.set(path, file)
  }
  return files
}

/**
 * The lines of a new file, as git counts them, or null for a binary file
 * (a NUL byte in its first 8000 bytes, as git checks) or one too large.
 */
async function countLines(path: string): Promise<number | null> {
  const info = await lstat(path)
  // A link is one line: the path that it points to.
  if (info.isSymbolicLink()) return 1
  if (!info.isFile()) return null
  if (info.size > COUNT_LIMIT_BYTES) return null
  const handle = await open(path, "r")
  try {
    const bytes = new Uint8Array(info.size)
    await handle.read(bytes, 0, info.size, 0)
    if (bytes.subarray(0, 8000).includes(0)) return null
    let lines = 0
    for (const byte of bytes) if (byte === 10) lines++
    if (bytes.length > 0 && bytes.at(-1) !== 10) lines++
    return lines
  } finally {
    await handle.close()
  }
}

/** The base branch of a place: the default branch of `origin`, else main or master. */
async function baseOf(
  top: string,
  signal: AbortSignal,
): Promise<{ ref: string; name: string } | null> {
  const [refs, head] = await Promise.all([
    git(
      top,
      [
        "for-each-ref",
        "--format=%(refname)%09%(symref)",
        "refs/remotes/origin/HEAD",
        "refs/heads/main",
        "refs/heads/master",
      ],
      signal,
    ),
    git(top, ["symbolic-ref", "-q", "HEAD"], signal),
  ])
  const current = head.code === 0 ? head.out.trim() : null
  const found = new Map<string, string>()
  for (const line of refs.out.split("\n")) {
    const [ref = "", symref = ""] = line.split("\t")
    if (ref !== "") found.set(ref, symref)
  }
  const candidates = [
    found.get("refs/remotes/origin/HEAD") ?? "",
    "refs/heads/main",
    "refs/heads/master",
  ]
  for (const ref of candidates) {
    if (ref === "" || ref === current) continue
    if (ref !== candidates[0] && !found.has(ref)) continue
    const name = ref.replace(/^refs\/(heads|remotes)\//, "")
    return { ref, name }
  }
  return null
}

/** Sorts the files by path, and cuts the list at the cap. */
function capped<T extends PlaceFile>(files: Iterable<T>) {
  const all = [...files].toSorted((a, b) =>
    a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
  )
  return {
    files: all.slice(0, PLACE_FILES_CAP),
    more: Math.max(0, all.length - PLACE_FILES_CAP),
  }
}

/**
 * Reads the changes of a place: null when the folder is no git work tree.
 * It throws when a git command fails or the read takes longer than the
 * limit.
 */
export async function readChanges(
  folder: string,
  { limitMs = CHANGES_LIMIT_MS }: { limitMs?: number } = {},
): Promise<PlaceChanges | null> {
  const signal = AbortSignal.timeout(limitMs)
  const place = await locate(folder, signal)
  if (place === null) return null
  const { top } = place
  const [head, base] = await Promise.all([
    git(top, ["rev-parse", "-q", "--verify", "HEAD^{commit}"], signal),
    baseOf(top, signal),
  ])
  // A repository with no commit compares against the tree of no file.
  const from =
    head.code === 0
      ? head.out.trim()
      : (await git(top, EMPTY_TREE_ARGS, signal)).out.trim()
  let mergeBase: string | null = null
  if (base !== null && head.code === 0) {
    const found = await git(top, ["merge-base", "HEAD", base.ref], signal)
    if (found.code === 0) mergeBase = found.out.trim()
  }
  const diff = (rev: string) =>
    git(
      top,
      [
        "diff",
        "--raw",
        "--numstat",
        "-z",
        "--no-renames",
        "--no-ext-diff",
        "--no-textconv",
        rev,
      ],
      signal,
    )
  const [againstHead, againstBase, others] = await Promise.all([
    diff(from),
    mergeBase === null ? null : diff(mergeBase),
    git(top, ["ls-files", "--others", "--exclude-standard", "-z"], signal),
  ])
  for (const run of [againstHead, againstBase, others]) {
    if (run !== null && run.code !== 0) {
      throw new Error(`git ended with code ${run.code}.`)
    }
  }

  // The untracked files are new in both views. A nested repository shows
  // as its folder, with a `/` at the end: it is not a file.
  const untracked = others.out
    .split("\0")
    .filter((path) => path !== "" && !path.endsWith("/"))
  const uncommitted = parseDiff(againstHead.out)
  const branch = againstBase === null ? null : parseDiff(againstBase.out)
  const fresh = new Map<string, DiffFile>(
    untracked.map((path) => [path, { path, added: 0, removed: 0, new: true }]),
  )
  const views = {
    uncommitted: capped([...uncommitted.values(), ...fresh.values()]),
    branch:
      branch === null
        ? null
        : capped(
            [...branch.values(), ...fresh.values()].map((file) =>
              uncommitted.has(file.path) || fresh.has(file.path)
                ? { ...file, uncommitted: true as const }
                : file,
            ),
          ),
  }
  // Counts the lines of the new files that a view shows, once each.
  const shown = new Set(
    [...views.uncommitted.files, ...(views.branch?.files ?? [])]
      .map((file) => file.path)
      .filter((path) => fresh.has(path)),
  )
  const counts = new Map<string, number | null>()
  await Promise.all(
    [...shown].map(async (path) => {
      counts.set(path, await countLines(join(top, path)).catch(() => null))
    }),
  )
  if (signal.aborted) throw new Error("The read of the changes took too long.")
  const withCounts = (files: PlaceFile[]): PlaceFile[] =>
    files.map((file) => {
      if (!counts.has(file.path)) return file
      const lines = counts.get(file.path) ?? null
      return lines === null
        ? { ...file, binary: true }
        : { ...file, added: lines }
    })
  return {
    uncommitted: {
      files: withCounts(views.uncommitted.files),
      more: views.uncommitted.more,
    },
    ...(views.branch === null || base === null
      ? {}
      : {
          branch: {
            files: withCounts(views.branch.files),
            more: views.branch.more,
            base: base.name,
          },
        }),
  }
}

/** The times of the reads, in ms. A test makes them short. */
export type ChangesTiming = {
  /** The quiet time after a change in the tree before a read. */
  debounceMs: number
  /** The longest wait of a read while the tree keeps changing. */
  maxWaitMs: number
  /** The safety read while a reader is open. */
  safetyMs: number
  /** The shortest time between two reads after tool results. */
  toolMs: number
  /** The time limit of one read. */
  limitMs: number
}

export const CHANGES_TIMING: ChangesTiming = {
  debounceMs: 200,
  maxWaitMs: 1_000,
  safetyMs: 5_000,
  toolMs: 500,
  limitMs: CHANGES_LIMIT_MS,
}

export type ChangesWatch = {
  /** The last list read, or null before the first read and for no git. */
  current(): PlaceChanges | null
  /** A reader opened the stream: a read now. The first starts the watchers. */
  open(): void
  /** A reader left. The last one stops the watchers and the timer. */
  leave(): void
  /** A tool result came: a read, at most once in `toolMs`. */
  toolResult(): void
  /** A turn ended: a read now. */
  turnEnded(): void
  /** The host stopped: no read, no watcher and no timer from now on. */
  stop(): void
  /** The watchers that run now, for the tests. */
  readonly watching: number
  /** Resolves when no read runs. For the tests. */
  idle(): Promise<void>
}

/**
 * A watcher error (a folder that went away) ends nothing: the safety read
 * still runs.
 */
function ignoreError() {
  return undefined
}

/**
 * The watch of the changes of one place. `folder` gives the folder of the
 * place, or undefined for none. `changed` is called after each read whose
 * list differs from the one before.
 */
export function makeChangesWatch(options: {
  folder: () => string | undefined
  changed: () => void
  timing?: Partial<ChangesTiming>
  read?: (folder: string) => Promise<PlaceChanges | null>
}): ChangesWatch {
  const timing = { ...CHANGES_TIMING, ...options.timing }
  const read =
    options.read ??
    ((folder: string) => readChanges(folder, { limitMs: timing.limitMs }))
  let current: PlaceChanges | null = null
  let shown = "null"
  let readers = 0
  let stopped = false
  let reading: Promise<void> | null = null
  let again = false
  /** Counts each start, so a start that a leave overtook does nothing. */
  let generation = 0
  let watchers: FSWatcher[] = []
  let safety: ReturnType<typeof setInterval> | null = null
  let toolTimer: ReturnType<typeof setTimeout> | null = null
  let lastToolRead = Number.NEGATIVE_INFINITY
  // The paths that changed since the last read, for the ignore check.
  let pending = new Set<string>()
  let pendingGit = false
  let quiet: ReturnType<typeof setTimeout> | null = null
  let longest: ReturnType<typeof setTimeout> | null = null

  function active() {
    return !stopped && readers > 0
  }

  async function readOnce() {
    const folder = options.folder()
    if (folder === undefined) return
    let next: PlaceChanges | null
    try {
      next = await read(folder)
    } catch {
      // A failed or slow read keeps the last list.
      return
    }
    const text = JSON.stringify(next)
    if (text === shown) return
    current = next
    shown = text
    if (!stopped) options.changed()
  }

  function request() {
    if (!active()) return
    if (reading !== null) {
      again = true
      return
    }
    reading = (async () => {
      do {
        again = false
        await readOnce()
      } while (again && active())
    })().finally(() => {
      reading = null
    })
  }

  function clearTimers() {
    for (const timer of [quiet, longest, toolTimer]) {
      if (timer !== null) clearTimeout(timer)
    }
    if (safety !== null) clearInterval(safety)
    quiet = null
    longest = null
    toolTimer = null
    safety = null
    pending = new Set()
    pendingGit = false
  }

  function closeWatchers() {
    generation++
    for (const watcher of watchers) watcher.close()
    watchers = []
    clearTimers()
  }

  /** The changes since the last read start one, unless git ignores each path. */
  async function settle(top: string) {
    if (quiet !== null) clearTimeout(quiet)
    if (longest !== null) clearTimeout(longest)
    quiet = null
    longest = null
    const paths = [...pending]
    const fromGit = pendingGit
    pending = new Set()
    pendingGit = false
    if (!active()) return
    if (fromGit || paths.length === 0) {
      request()
      return
    }
    const ignored = await git(
      top,
      ["check-ignore", "--stdin", "-z"],
      AbortSignal.timeout(timing.limitMs),
      `${paths.join("\0")}\0`,
    ).catch(() => null)
    // Exit 1: no path is ignored. A failed check reads, to be safe.
    const count =
      ignored === null || ignored.code > 1
        ? 0
        : ignored.out.split("\0").filter((path) => path !== "").length
    if (count < paths.length) request()
  }

  function changedPath(top: string, path: string | null) {
    if (!active()) return
    if (path === null) pendingGit = true
    else pending.add(path)
    if (quiet !== null) clearTimeout(quiet)
    quiet = setTimeout(() => void settle(top), timing.debounceMs)
    longest ??= setTimeout(() => void settle(top), timing.maxWaitMs)
  }

  async function startWatchers() {
    const own = ++generation
    const folder = options.folder()
    if (folder === undefined) return
    const place = await locate(folder)
    if (place === null || own !== generation || !active()) return
    const { top, gitDir } = place
    try {
      const tree = watch(top, { recursive: true }, (_event, name) => {
        const path = name === null ? null : String(name)
        // The inside of `.git`: its `HEAD` and index come through the
        // watcher of the git folder below.
        if (path === ".git" || path?.startsWith(".git/")) return
        changedPath(top, path)
      })
      tree.on("error", ignoreError)
      watchers.push(tree)
      const data = watch(gitDir, (_event, name) => {
        const file = name === null ? null : String(name)
        if (file === null || file === "HEAD" || file === "index") {
          changedPath(top, null)
        }
      })
      data.on("error", ignoreError)
      watchers.push(data)
    } catch {
      // A tree that cannot be watched still gets the other reads.
    }
    safety = setInterval(request, timing.safetyMs)
    safety.unref()
  }

  return {
    current: () => current,
    open() {
      if (stopped) return
      readers++
      if (readers === 1) void startWatchers()
      request()
    },
    leave() {
      if (readers === 0) return
      readers--
      if (readers === 0) closeWatchers()
    },
    toolResult() {
      if (!active() || toolTimer !== null) return
      const wait = lastToolRead + timing.toolMs - Date.now()
      if (wait <= 0) {
        lastToolRead = Date.now()
        request()
        return
      }
      toolTimer = setTimeout(() => {
        toolTimer = null
        lastToolRead = Date.now()
        request()
      }, wait)
    },
    turnEnded() {
      request()
    },
    stop() {
      stopped = true
      closeWatchers()
    },
    get watching() {
      return watchers.length
    },
    async idle() {
      while (reading !== null) await reading
    },
  }
}
