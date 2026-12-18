// The lookup of the repository marks (needs-you sidebar, issue 06). It reads
// the file tree of a repository on its default branch with the GitHub App
// client (Contents: read), picks the icon file that ranks first, and stores
// its bytes, so the sidebar never waits for GitHub. It runs for a repository that a thread names with no mark yet,
// then at most once a day. A repository with an upload is never read.
//
// An SVG from a repository is not trusted. The image route sends it with a
// sandbox CSP and nosniff, and the app shows it only in an img tag.

import {
  getMarkSummary,
  markLookupFailed,
  markVersion,
  repositoriesToCheck,
  storeLookedUpMark,
  touchLookedUpMark,
} from "../db/repository-marks"

import type { Db } from "../db/pool"
import type { GitHubClient } from "../github/app"

// The file names of an icon, best first. An app keeps its favicon where its
// build reads it (web/public, site/src, crates/<name>/www), so the name ranks
// before the folder. Measured on the 14 repositories of the service on
// 2026-12-18: three fixed paths found one icon, this order finds seven.
const markNames: readonly RegExp[] = [
  /^favicon\.svg$/,
  /^(app-?)?icon\.svg$/,
  /^logo\.svg$/,
]

// Folders whose images are not the icon of the repository.
const skippedFolders = new Set([
  "node_modules",
  "vendor",
  "test",
  "tests",
  "__tests__",
  "fixtures",
  "snapshots",
  "__snapshots__",
  "examples",
])

// The candidates that the lookup reads, best first: a file that is not an
// SVG after all lets the next one try.
const MAX_READS = 3

/** The largest mark, an upload or a file of a repository. */
export const MARK_MAX_BYTES = 256 * 1024

const DAY_MS = 24 * 60 * 60 * 1000
// A read that failed (no installation, a 5xx, the time limit) waits this
// long, so a repository that the App does not reach costs one token call an
// hour, not one a sweep. The row keeps the time, so the sweep reads the next
// repositories meanwhile. No data supports 1h.
const RETRY_MS = 60 * 60 * 1000
// The repositories of one sweep. Each costs one tree read and up to
// MAX_READS file reads.
const SWEEP_LIMIT = 20

type Listener = () => void
const listeners = new Set<Listener>()

/**
 * Tells each open tab that a mark changed: the live stream of /api/events
 * sends a `marks` frame, and the app reads the marks again.
 */
export function publishMarkChange(): void {
  for (const listener of listeners) {
    try {
      listener()
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error)
      console.error(`A mark change listener failed: ${text}`)
    }
  }
}

/** Listens to the changes of the marks until the returned function runs. */
export function subscribeMarkChanges(listener: Listener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export type MarkLookup = {
  /**
   * Reads the files of one repository now, unless it has an upload, and
   * sends a `marks` frame when the mark changed.
   */
  check(repository: string): Promise<void>
  /** Reads each repository that is due. One frame stands for every change. */
  sweep(): Promise<void>
  /** Sweeps now, then every `everyMs`, until `stop`. */
  start(): void
  /** Ends the sweeps, and waits for the sweep and each check in flight. */
  stop(): Promise<void>
}

export function createMarkLookup(deps: {
  db: Db
  github: Pick<GitHubClient, "request">
  /** Default one minute, so a new repository shows its mark soon. */
  everyMs?: number
  now?: () => Date
}): MarkLookup {
  const { db, github } = deps
  const now = deps.now ?? (() => new Date())
  // The checks that a removal of an upload started: stop waits for them.
  const inFlight = new Set<Promise<void>>()
  let timer: ReturnType<typeof setTimeout> | undefined
  let running: Promise<void> = Promise.resolve()
  let stopped = false

  async function read(
    repository: string,
  ): Promise<{ path: string; mediaType: string; bytes: Uint8Array } | null> {
    const tree = await github.request(repository, "git/trees/HEAD?recursive=1")
    // 404: no default branch. 409: an empty repository.
    if (tree.status === 404 || tree.status === 409) return null
    if (!tree.ok) {
      throw new Error(`GitHub answered ${tree.status} for the file tree.`)
    }
    const candidates = rankMarkPaths(treeFiles(await tree.json()))
    for (const path of candidates.slice(0, MAX_READS)) {
      const encoded = path.split("/").map(encodeURIComponent).join("/")
      const response = await github.request(repository, `contents/${encoded}`)
      if (response.status === 404) continue
      if (!response.ok) {
        throw new Error(`GitHub answered ${response.status} for ${path}.`)
      }
      const bytes = svgBytes(await response.json())
      if (bytes !== null) {
        return { path, mediaType: "image/svg+xml", bytes }
      }
    }
    return null
  }

  /** Reads one repository. True when the list of the marks changed. */
  async function lookUp(repository: string): Promise<boolean> {
    let found: Awaited<ReturnType<typeof read>>
    try {
      found = await read(repository)
    } catch (error) {
      await markLookupFailed(db, repository, now())
      const text = error instanceof Error ? error.message : String(error)
      console.warn(`The mark lookup of ${repository} failed: ${text}`)
      return false
    }
    const before = await getMarkSummary(db, repository)
    const version = found === null ? null : markVersion(found.bytes)
    const path = found?.path ?? null
    // The daily read of the same file: only the time changes.
    if (
      before?.source === "repo" &&
      before.version === version &&
      before.path === path
    ) {
      await touchLookedUpMark(db, repository, now())
      return false
    }
    return storeLookedUpMark(db, repository, found, now())
  }

  function check(repository: string): Promise<void> {
    if (stopped) return Promise.resolve()
    const checking = lookUp(repository).then((changed) => {
      if (changed) publishMarkChange()
    })
    inFlight.add(checking)
    void checking
      .catch(() => undefined)
      .finally(() => inFlight.delete(checking))
    return checking
  }

  async function sweep(): Promise<void> {
    const at = now().getTime()
    const due = await repositoriesToCheck(
      db,
      {
        staleBefore: new Date(at - DAY_MS),
        retryBefore: new Date(at - RETRY_MS),
      },
      SWEEP_LIMIT,
    )
    let changed = false
    try {
      for (const repository of due) {
        if (stopped) return
        if (await lookUp(repository)) changed = true
      }
    } finally {
      if (changed) publishMarkChange()
    }
  }

  function schedule(): void {
    if (stopped) return
    timer = setTimeout(() => {
      running = sweep()
        .catch((error: unknown) => {
          const text = error instanceof Error ? error.message : String(error)
          console.warn(`The mark sweep failed: ${text}`)
        })
        .finally(schedule)
    }, deps.everyMs ?? 60_000)
  }

  return {
    check,
    sweep,
    start() {
      running = sweep()
        .catch((error: unknown) => {
          const text = error instanceof Error ? error.message : String(error)
          console.warn(`The mark sweep failed: ${text}`)
        })
        .finally(schedule)
    },
    async stop() {
      stopped = true
      clearTimeout(timer)
      await Promise.allSettled([running, ...inFlight])
    },
  }
}

/**
 * The files of a git tree answer, with their sizes. A tree that GitHub cut
 * short (over 100,000 entries) still lists its first files, and the lookup
 * ranks those.
 */
function treeFiles(body: unknown): { path: string; size: number }[] {
  if (typeof body !== "object" || body === null) return []
  const { tree } = body as { tree?: unknown }
  if (!Array.isArray(tree)) return []
  return tree.flatMap((entry: unknown) => {
    if (typeof entry !== "object" || entry === null) return []
    const { type, path, size } = entry as Record<string, unknown>
    if (type !== "blob" || typeof path !== "string") return []
    if (typeof size !== "number") return []
    return [{ path, size }]
  })
}

/**
 * The icon files of a repository tree, best first: by the rank of the file
 * name, then the fewest folders, then the path. A file over MARK_MAX_BYTES
 * or in a test or vendor folder is left out.
 */
export function rankMarkPaths(
  files: readonly { path: string; size: number }[],
): string[] {
  const ranked = files.flatMap(({ path, size }) => {
    if (size > MARK_MAX_BYTES) return []
    const parts = path.split("/")
    const name = (parts.at(-1) ?? "").toLowerCase()
    const rank = markNames.findIndex((pattern) => pattern.test(name))
    if (rank === -1) return []
    const folders = parts.slice(0, -1)
    if (folders.some((folder) => skippedFolders.has(folder.toLowerCase()))) {
      return []
    }
    return [{ path, rank, depth: folders.length }]
  })
  ranked.sort(
    (a, b) =>
      a.rank - b.rank ||
      a.depth - b.depth ||
      (a.path < b.path ? -1 : a.path > b.path ? 1 : 0),
  )
  return ranked.map(({ path }) => path)
}

/**
 * The bytes of a file answer of the contents API, when it is an SVG of at
 * most MARK_MAX_BYTES. Null for a folder, a link, a large file or another
 * format.
 */
function svgBytes(body: unknown): Uint8Array | null {
  if (typeof body !== "object" || body === null) return null
  const file = body as Record<string, unknown>
  if (file.type !== "file" || file.encoding !== "base64") return null
  if (typeof file.content !== "string") return null
  if (typeof file.size !== "number" || file.size > MARK_MAX_BYTES) return null
  const bytes = new Uint8Array(Buffer.from(file.content, "base64"))
  if (bytes.byteLength === 0 || bytes.byteLength > MARK_MAX_BYTES) return null
  // A long comment or doctype can come before the svg element, so the scan
  // reads the whole file: at most MARK_MAX_BYTES.
  const text = new TextDecoder().decode(bytes)
  return /<svg[\s>]/i.test(text) ? bytes : null
}
