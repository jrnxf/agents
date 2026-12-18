// The sweeper (M4 6.6): it removes what a run left. The executor removes the
// workspace of a run at its end. The sweeper finds what is still there: after
// a stop of the service at a bad moment, after a removal that failed, and
// after the keep time of a volume. It runs at the start and then each hour.
// It sees only the objects with the instance label of this service, so it
// leaves the sandboxes of another service on the same Podman account.
//
//   a run with no row                   containers, volume and proxy go
//   a queued, running or waiting run    nothing goes
//   an ended run with a `live` row      the same as at the end of the run
//   a `kept` volume, in its keep time   the volume stays, the rest goes
//   a held volume                       the volume stays, the rest goes
//   a `kept` volume, after it           containers, volume and proxy go
//   any other ended run                 containers, volume and proxy go
//
// The scratch volume of a run (/tmp) goes with its container, so "the rest"
// takes it too, also for a run whose volume stays.
//
// Before that, it settles the source lease of each held workspace
// (interactive session 5.2): a follow-up that passed its checkpoint takes the
// volume of the run that it continues. At low disk it removes kept volumes
// before their keep time, those of succeeded runs first.
//
// Then it removes the mirror refs of each run whose workspace is not `live`
// or `kept`. A kept run keeps them with its volume: a rerun of `pr.open` reads
// the approved commit through them (M4 6.7).
//
// Last, it removes each profile image that is not the image of the current
// build key of a profile in use (run profile 3.6). Podman keeps an image that
// a container uses, so a live sandbox keeps its image.

import {
  claimKeptRemoval,
  hasWorkspaces,
  listEndedLiveWorkspaces,
  listExpiredWorkspaces,
  listRemovableWorkspaces,
  listRunLeftovers,
  type RunLeftover,
} from "../db/workspaces"
import { isTerminalState } from "../runs/lifecycle"
import { createSourceLeases } from "../runs/source-lease"
import { createWorkspaces } from "../runs/workspace"
import { LIST_LIMIT_MS } from "./podman-run"

import type { Db } from "../db/pool"
import type { ProfileImages } from "../profile/image"
import type { Mirrors } from "../repo/mirror"
import type { Egress } from "./egress"
import type { Sandbox } from "./types"

export const SWEEP_INTERVAL_MS = 60 * 60_000

const GIB = 1024 ** 3

export type SweeperDeps = {
  db: Db
  sandbox: Sandbox
  egress?: Egress
  /** The mirrors of the executor, so a removal waits for its turn. */
  mirrors?: Pick<Mirrors, "forget">
  /**
   * The profile images, and the hashes of the profiles in use. With none,
   * the sweep leaves the profile images.
   */
  profileImages?: {
    images: Pick<ProfileImages, "sweep">
    hashesInUse: () => Promise<readonly string[]>
  }
  /** `config.sandbox.keepDays`. */
  keepDays: number
  /**
   * `config.sandbox.minFreeDiskGb`. Under it, kept volumes go before their
   * keep time. Default: 0, which turns early removal off.
   */
  minFreeDiskGb?: number
  /** True when an agent of the registry has a workspace. */
  hasWorkspaceAgent: () => boolean
  now?: () => Date
  log: (message: string) => void
  /** An abort ends the sweep after the step that is in flight. */
  signal?: AbortSignal
  /**
   * Hears each change of the state of a workspace row, so an open run page
   * shows the end or the removal without a reload. Must not throw. The sweep
   * waits for it, so a stop of the sweeper leaves no read in flight.
   */
  onWorkspaceChange?: (runId: string) => Promise<void> | void
}

function describeError(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  return text.split("\n")[0] ?? text
}

function stepper(deps: SweeperDeps) {
  const { sandbox, egress, log } = deps
  async function step(what: string, work: () => Promise<void>) {
    if (deps.signal?.aborted) return
    try {
      await work()
    } catch (error) {
      log(`The sweeper could not ${what}: ${describeError(error)}`)
    }
  }
  async function removeAll(runId: string) {
    await sandbox.remove(runId)
    // After the sandbox: its container mounts the folder of the proxy.
    await egress?.remove(runId)
  }
  return { step, removeAll }
}

/**
 * Early removal at low disk (interactive session 5.2): removes kept volumes
 * until the free disk is at `minFreeDiskGb` again. The volumes of succeeded
 * runs go first, then those of failed and cancelled runs, the oldest keep
 * time first in each. A live or a held volume never goes. Returns the count
 * of removed volumes.
 */
export async function freeDisk(deps: SweeperDeps): Promise<number> {
  const { db, sandbox, log } = deps
  const { step, removeAll } = stepper(deps)
  const min = (deps.minFreeDiskGb ?? 0) * GIB
  if (min === 0) return 0
  let removed = 0
  await step("free the disk", async () => {
    let free = await sandbox.freeDiskBytes()
    if (free >= min) return
    for (const { runId } of await listRemovableWorkspaces(db)) {
      if (free >= min || deps.signal?.aborted) return
      // The mark first: a lease that came after the list keeps its volume.
      if (!(await claimKeptRemoval(db, runId, "disk"))) continue
      await deps.onWorkspaceChange?.(runId)
      await step(`remove the volume of the run ${runId}`, async () => {
        await removeAll(runId)
        removed++
        log(
          `The sweeper removed the kept volume of the run ${runId} for free disk.`,
        )
      })
      free = await sandbox.freeDiskBytes()
    }
  })
  return removed
}

/**
 * One sweep. A failed step goes to the log, the rest goes on, and the next
 * sweep tries it again.
 */
export async function sweep(deps: SweeperDeps): Promise<void> {
  const { db, sandbox, egress, log } = deps
  const now = deps.now ?? (() => new Date())
  const { step, removeAll } = stepper(deps)

  // A service that never had a workspace starts no Podman. It also removes
  // nothing of another service of the same account.
  if (!deps.hasWorkspaceAgent() && !(await hasWorkspaces(db))) return

  await step("end the workspaces of ended runs", async () => {
    const workspaces = createWorkspaces({
      db,
      sandbox,
      egress,
      now,
      log,
      keepDays: deps.keepDays,
    })
    for (const { runId } of await listEndedLiveWorkspaces(db)) {
      if (await workspaces.end(runId)) await deps.onWorkspaceChange?.(runId)
    }
  })

  // After the end of the live workspaces: a follow-up that ended there ends
  // its lease here.
  await step("settle the source leases", async () => {
    await createSourceLeases({
      db,
      sandbox,
      egress,
      now,
      log,
      onWorkspaceChange: deps.onWorkspaceChange,
    }).settleAll()
  })

  await step("remove the volumes past their keep time", async () => {
    for (const { runId } of await listExpiredWorkspaces(db, now())) {
      // The mark first: a lease that came after the list keeps its volume. A
      // removal that fails leaves a `removed` row, and the pass over
      // leftovers below removes the volume.
      if (!(await claimKeptRemoval(db, runId, "keep_time", now()))) continue
      await deps.onWorkspaceChange?.(runId)
      await step(`remove the volume of the run ${runId}`, async () => {
        await removeAll(runId)
        log(`The sweeper removed the kept volume of the run ${runId}.`)
      })
    }
  })

  await freeDisk(deps)

  // The lists come first and the rows after them: a run has its row before it
  // has a container, so a new run is never taken for an orphan. A list has a
  // time limit, so a hung Podman fails the step and the next sweep runs.
  const found = new Set<string>()
  const listed = { timeLimitMs: LIST_LIMIT_MS }
  await step("list the sandboxes", async () => {
    for (const entry of await sandbox.list(listed)) found.add(entry.runId)
  })
  await step("list the egress proxies", async () => {
    for (const runId of (await egress?.list(listed)) ?? []) found.add(runId)
  })
  await step("remove the leftovers of runs", async () => {
    if (found.size === 0) return
    const rows = await listRunLeftovers(db, [...found])
    for (const runId of found) {
      const row = rows.get(runId)
      const remove = removalFor(row, now())
      if (remove === "nothing") continue
      await step(`remove what the run ${runId} left`, async () => {
        if (remove === "containers") {
          await sandbox.removeContainer(runId)
          await egress?.remove(runId)
          return
        }
        // A lease that came after the list keeps the volume.
        if (row?.workspaceState === "kept") {
          if (!(await claimKeptRemoval(db, runId, "keep_time", now()))) {
            await sandbox.removeContainer(runId)
            await egress?.remove(runId)
            return
          }
          await deps.onWorkspaceChange?.(runId)
        }
        await removeAll(runId)
        log(`The sweeper removed the sandbox of the run ${runId}.`)
      })
    }
  })

  // After the steps above, so a volume that went this sweep takes its refs.
  // A run makes its workspace row before its first ref.
  await step("remove the mirror refs of ended runs", async () => {
    const removed = await deps.mirrors?.forget(async (runIds) => {
      const rows = await listRunLeftovers(db, runIds)
      return new Set(
        runIds.filter((runId) => {
          const row = rows.get(runId)
          const state = row?.workspaceState
          // A held workspace is kept too. The check does not trust that.
          return state === "live" || state === "kept" || row?.heldBy != null
        }),
      )
    }, deps.signal)
    if (removed !== undefined && removed > 0) {
      log(`The sweeper removed ${removed} mirror refs of ended runs.`)
    }
  })

  const profileImages = deps.profileImages
  if (profileImages !== undefined) {
    await step("remove the unused profile images", async () => {
      const { removed, failed } = await profileImages.images.sweep(
        profileImages.hashesInUse,
      )
      if (removed.length > 0) {
        log(
          `The sweeper removed ${removed.length} unused profile images: ${removed.join(", ")}.`,
        )
      }
      for (const { tag, error } of failed) {
        log(`The sweeper could not remove the profile image ${tag}: ${error}`)
      }
    })
  }
}

/** What the sweeper removes of a run: `containers` keeps the volume. */
function removalFor(
  row: RunLeftover | undefined,
  now: Date,
): "nothing" | "containers" | "everything" {
  if (row === undefined) return "everything"
  if (!isTerminalState(row.runState)) return "nothing"
  // The end of the run is at work now, or the first step failed.
  if (row.workspaceState === "live") return "nothing"
  // A follow-up or a retry copies the volume now (interactive session 5.2).
  if (row.heldBy !== null) return "containers"
  const kept =
    row.workspaceState === "kept" &&
    row.keepUntil !== null &&
    row.keepUntil > now
  return kept ? "containers" : "everything"
}

export type Sweeper = {
  stop(): Promise<void>
  /**
   * Runs early removal at low disk now, after the sweep in flight. A call
   * while one waits joins it. Resolves with the count of removed volumes.
   * Never throws.
   */
  freeDisk(): Promise<number>
}

/**
 * Sweeps at once, then every `intervalMs` after the end of the last sweep.
 * `stop` ends a sweep that is in flight after its step, and waits for it, so
 * the pool can close after it.
 */
export function startSweeper(
  deps: SweeperDeps & { intervalMs?: number },
): Sweeper {
  const stopped = new AbortController()
  const withSignal = { ...deps, signal: stopped.signal }
  let timer: ReturnType<typeof setTimeout> | undefined
  // One pass at a time: a sweep and an early removal touch the same rows.
  let tail: Promise<void> = Promise.resolve()
  const serial = (work: () => Promise<void>) => {
    const next = tail.then(work).catch((error: unknown) => {
      deps.log(`The sweep failed: ${describeError(error)}`)
    })
    tail = next
    return next
  }
  let waitingFree: Promise<number> | null = null
  const run = () => {
    void serial(() => sweep(withSignal)).then(() => {
      if (stopped.signal.aborted) return
      timer = setTimeout(run, deps.intervalMs ?? SWEEP_INTERVAL_MS)
      timer.unref?.()
    })
  }
  run()
  return {
    async stop() {
      stopped.abort()
      clearTimeout(timer)
      await tail
    },
    freeDisk() {
      if (stopped.signal.aborted) return Promise.resolve(0)
      waitingFree ??= (async () => {
        let removed = 0
        await serial(async () => {
          // A call after this point waits for the next pass.
          waitingFree = null
          removed = await freeDisk(withSignal)
        })
        return removed
      })()
      return waitingFree
    },
  }
}
