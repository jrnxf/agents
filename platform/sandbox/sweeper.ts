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
//   a `kept` volume, after it           containers, volume and proxy go
//   any other ended run                 containers, volume and proxy go
//
// Then it removes the mirror refs of each run whose workspace is not `live`
// or `kept`. A failed run keeps them with its volume: a rerun of `pr.open`
// reads the approved commit through them (M4 6.7).

import type { Db } from "../db/pool"
import {
  hasWorkspaces,
  listEndedLiveWorkspaces,
  listExpiredWorkspaces,
  listRunLeftovers,
  markWorkspaceRemoved,
  type RunLeftover,
} from "../db/workspaces"
import type { Mirrors } from "../repo/mirror"
import { isTerminalState } from "../runs/lifecycle"
import { createWorkspaces } from "../runs/workspace"
import type { Egress } from "./egress"
import { LIST_LIMIT_MS } from "./podman-run"
import type { Sandbox } from "./types"

export const SWEEP_INTERVAL_MS = 60 * 60_000

export type SweeperDeps = {
  db: Db
  sandbox: Sandbox
  egress?: Egress
  /** The mirrors of the executor, so a removal waits for its turn. */
  mirrors?: Pick<Mirrors, "forget">
  /** `config.sandbox.keepDays`. */
  keepDays: number
  /** True when an agent of the registry has a workspace. */
  hasWorkspaceAgent: () => boolean
  now?: () => Date
  log: (message: string) => void
  /** An abort ends the sweep after the step that is in flight. */
  signal?: AbortSignal
}

function describeError(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  return text.split("\n")[0] ?? text
}

/**
 * One sweep. A failed step goes to the log, the rest goes on, and the next
 * sweep tries it again.
 */
export async function sweep(deps: SweeperDeps): Promise<void> {
  const { db, sandbox, egress, log } = deps
  const now = deps.now ?? (() => new Date())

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
    for (const { runId, state } of await listEndedLiveWorkspaces(db)) {
      await workspaces.end(runId, state)
    }
  })

  await step("remove the volumes past their keep time", async () => {
    for (const { runId } of await listExpiredWorkspaces(db, now())) {
      await step(`remove the volume of the run ${runId}`, async () => {
        await removeAll(runId)
        await markWorkspaceRemoved(db, runId)
        log(`The sweeper removed the kept volume of the run ${runId}.`)
      })
    }
  })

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
        await removeAll(runId)
        if (row?.workspaceState === "kept") {
          await markWorkspaceRemoved(db, runId)
        }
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
          const state = rows.get(runId)?.workspaceState
          return state === "live" || state === "kept"
        })
      )
    }, deps.signal)
    if (removed !== undefined && removed > 0) {
      log(`The sweeper removed ${removed} mirror refs of ended runs.`)
    }
  })
}

/** What the sweeper removes of a run: `containers` keeps the volume. */
function removalFor(
  row: RunLeftover | undefined,
  now: Date
): "nothing" | "containers" | "everything" {
  if (row === undefined) return "everything"
  if (!isTerminalState(row.runState)) return "nothing"
  // The end of the run is at work now, or the first step failed.
  if (row.workspaceState === "live") return "nothing"
  const kept =
    row.workspaceState === "kept" &&
    row.keepUntil !== null &&
    row.keepUntil > now
  return kept ? "containers" : "everything"
}

export type Sweeper = { stop(): Promise<void> }

/**
 * Sweeps at once, then every `intervalMs` after the end of the last sweep.
 * `stop` ends a sweep that is in flight after its step, and waits for it, so
 * the pool can close after it.
 */
export function startSweeper(
  deps: SweeperDeps & { intervalMs?: number }
): Sweeper {
  const stopped = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  let inFlight: Promise<void> = Promise.resolve()
  const run = () => {
    inFlight = sweep({ ...deps, signal: stopped.signal })
      .catch((error: unknown) => {
        deps.log(`The sweep failed: ${describeError(error)}`)
      })
      .then(() => {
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
      await inFlight
    },
  }
}
