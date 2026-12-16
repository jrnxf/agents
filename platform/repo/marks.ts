// The lookup of the repository marks (needs-you sidebar, issue 06). It reads
// three icon files of a repository on its default branch with the GitHub App
// client (Contents: read), and stores the bytes, so the sidebar never waits
// for GitHub. It runs for a repository that a thread names with no mark yet,
// then at most once a day. A repository with an upload is never read.
//
// An SVG from a repository is not trusted. The image route sends it with a
// sandbox CSP and nosniff, and the app shows it only in an img tag.

import {
  getRepositoryMark,
  markVersion,
  repositoriesToCheck,
  storeLookedUpMark,
} from "../db/repository-marks"

import type { Db } from "../db/pool"
import type { GitHubClient } from "../github/app"

/** The icon files of a repository, in the order that the lookup reads them. */
export const markPaths = [
  "favicon.svg",
  "public/favicon.svg",
  "app/icon.svg",
] as const

/** The largest mark, an upload or a file of a repository. */
export const MARK_MAX_BYTES = 256 * 1024

const DAY_MS = 24 * 60 * 60 * 1000
// A read that failed (no installation, a 5xx, the time limit) waits this
// long, so a repository that the App does not reach costs one token call an
// hour, not one a sweep. No data supports 1h.
const RETRY_MS = 60 * 60 * 1000
// The repositories of one sweep. Each costs up to three reads.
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
  /** Reads the files of one repository now, unless it has an upload. */
  check(repository: string): Promise<void>
  /** Reads each repository that is due. */
  sweep(): Promise<void>
  /** Sweeps now, then every `everyMs`, until `stop`. */
  start(): void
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
  const failedAt = new Map<string, number>()
  let timer: ReturnType<typeof setTimeout> | undefined
  let running: Promise<void> = Promise.resolve()
  let stopped = false

  async function read(
    repository: string,
  ): Promise<{ path: string; mediaType: string; bytes: Uint8Array } | null> {
    for (const path of markPaths) {
      const response = await github.request(repository, `contents/${path}`)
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

  async function check(repository: string): Promise<void> {
    const key = repository.toLowerCase()
    let found: Awaited<ReturnType<typeof read>>
    try {
      found = await read(repository)
    } catch (error) {
      failedAt.set(key, now().getTime())
      const text = error instanceof Error ? error.message : String(error)
      console.warn(`The mark lookup of ${repository} failed: ${text}`)
      return
    }
    failedAt.delete(key)
    const before = (await getRepositoryMark(db, repository))?.version ?? null
    const wrote = await storeLookedUpMark(db, repository, found, now())
    const after = found === null ? null : markVersion(found.bytes)
    if (wrote && before !== after) publishMarkChange()
  }

  async function sweep(): Promise<void> {
    const at = now().getTime()
    const due = await repositoriesToCheck(
      db,
      new Date(at - DAY_MS),
      SWEEP_LIMIT,
    )
    for (const repository of due) {
      if (stopped) return
      const failed = failedAt.get(repository.toLowerCase())
      if (failed !== undefined && at - failed < RETRY_MS) continue
      await check(repository)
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
      await running
    },
  }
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
  const text = new TextDecoder().decode(bytes.subarray(0, 4096))
  return /<svg[\s>]/i.test(text) ? bytes : null
}
