// The sweep of the attachments (interactive session spec 5.5, 8). An unsent
// upload goes 24 hours after its upload or its release. A sent one goes when
// no run of its chat can use it: none is live and no workspace is kept. Then
// the files that no row keeps go: a removed row, a crash between the move of
// the file and its row, or the temporary file of a cut upload. The sweep
// runs at the start and every hour, in its own module: the sandbox sweeper
// stops early when no agent has a workspace, and an agent with no workspace
// can still take images.

import { keptIds, removeSent, removeUnsent } from "../db/attachments"
import { attachmentLimits } from "./limits"

import type { Db } from "../db/pool"
import type { AttachmentStore } from "./store"

const SWEEP_INTERVAL_MS = 60 * 60_000

const uuidName =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

export type AttachmentSweepDeps = {
  db: Db
  store: AttachmentStore
  /** `config.sandbox.keepDays`: how long a run with no workspace keeps them. */
  keepDays: number
  now?: () => Date
}

export type AttachmentSweepCounts = {
  /** Unsent uploads that passed 24 hours. */
  unsent: number
  /** Sent attachments that no run of their chat can use now. */
  sent: number
  /** Files with no row that keeps them. */
  files: number
  /** Temporary files of no upload in flight. */
  temps: number
}

export async function sweepAttachments(
  deps: AttachmentSweepDeps,
): Promise<AttachmentSweepCounts> {
  const { db, store } = deps
  const now = deps.now?.() ?? new Date()
  const unsent = await removeUnsent(
    db,
    new Date(now.getTime() - attachmentLimits.unsentMs),
  )
  const sent = await removeSent(db, deps.keepDays)
  // A file of an upload in flight is not in the list, so its row can come
  // after this read.
  const stored = (await store.storedIds()).filter((id) => uuidName.test(id))
  const kept = await keptIds(db, stored)
  const gone = stored.filter((id) => !kept.has(id))
  await store.remove(gone)
  const temps = await store.clearTemps()
  return {
    unsent: unsent.length,
    sent: sent.length,
    files: gone.length,
    temps,
  }
}

export type AttachmentSweeper = { stop(): Promise<void> }

/** Sweeps at once, then every hour after the end of the last sweep. */
export function startAttachmentSweeper(
  deps: AttachmentSweepDeps & {
    log: (line: string) => void
    intervalMs?: number
  },
): AttachmentSweeper {
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let inFlight: Promise<void> = Promise.resolve()
  const run = () => {
    inFlight = sweepAttachments(deps)
      .then(
        (counts) => {
          if (counts.files + counts.temps > 0) {
            deps.log(
              `The attachment sweep removed ${counts.files} file(s) and ${counts.temps} temporary file(s).`,
            )
          }
        },
        (error: unknown) => {
          const message = error instanceof Error ? error.message : String(error)
          deps.log(`The attachment sweep failed: ${message}`)
        },
      )
      .then(() => {
        if (stopped) return
        timer = setTimeout(run, deps.intervalMs ?? SWEEP_INTERVAL_MS)
        timer.unref?.()
      })
  }
  run()
  return {
    async stop() {
      stopped = true
      clearTimeout(timer)
      await inFlight
    },
  }
}
