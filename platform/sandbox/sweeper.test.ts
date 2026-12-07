// The sweeper (M4 6.6): it removes what a run left. A kept volume goes after
// its keep time. A container, a volume or a proxy of a run with no row, or of a
// run that ended, goes at the start of the service and then each hour. The
// work of a run that has not ended stays.
//
// The sandbox is the fake, and the egress keeps its run ids in memory. The
// tests assert what is left behind the two boundaries, and the workspace rows.

import { afterAll, beforeAll, describe, expect, test } from "bun:test"

import { endRun } from "../db/approvals"
import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import { createRun, moveRun } from "../db/runs"
import {
  getWorkspace,
  insertWorkspace,
  keepWorkspace,
  markWorkspaceRemoved,
} from "../db/workspaces"
import { createFakeSandbox, type FakeSandbox } from "./fake"
import { freeDisk, startSweeper, sweep, type SweeperDeps } from "./sweeper"
import { sandboxName, type SandboxSpec } from "./types"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"

import type { RunState } from "../runs/lifecycle"
import type { Egress } from "./egress"

let postgres: TestPostgres
let db: Db

beforeAll(async () => {
  postgres = await startPostgres()
  await migrate(postgres.url)
  db = createDb(postgres.url)
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await db.close()
  await postgres.stop()
})

const NOW = new Date("2026-12-01T10:00:00Z")
const dayMs = 24 * 60 * 60 * 1000
const daysFromNow = (days: number) => new Date(NOW.getTime() + days * dayMs)

const spec: SandboxSpec = {
  image: "fake",
  limits: { memoryMb: 512, cpus: 1, pids: 64, diskMb: 1024 },
}

// An egress that starts no proxy. It holds the run ids that have a proxy
// container or a folder, as the real one lists them.
function memoryEgress(runIds: string[] = []) {
  const left = new Set(runIds)
  const egress: Egress = {
    async start(runId) {
      left.add(runId)
      return undefined
    },
    async stop() {},
    async remove(runId) {
      left.delete(runId)
    },
    async log() {
      return []
    },
    async list() {
      return [...left]
    },
  }
  return { egress, left }
}

async function newRun(state: RunState): Promise<string> {
  const run = await createRun(db, {
    agentId: "ws-agent",
    trigger: { kind: "manual" },
    title: "Sweeper run",
    pool: "plan",
  })
  if (state === "queued") return run.id
  await moveRun(db, run.id, "running")
  if (state === "waiting") await moveRun(db, run.id, "waiting")
  if (state === "succeeded" || state === "failed" || state === "cancelled") {
    const failure = { message: "A step failed.", step: null }
    const detail = state === "failed" ? { failure } : {}
    await endRun(db, run.id, state, detail, "running")
  }
  return run.id
}

const row = (runId: string) =>
  insertWorkspace(db, {
    runId,
    volume: sandboxName(runId),
    branch: "agent/ws-agent/1",
  })

/** "container+volume", "volume" or "nothing". */
function left(sandbox: FakeSandbox, runId: string): string {
  const state = sandbox.state(runId)
  if (state === undefined) return "nothing"
  return state === "removed" ? "volume" : "container+volume"
}

function setup(egressIds: string[] = [], extra: Partial<SweeperDeps> = {}) {
  const sandbox = createFakeSandbox()
  const proxies = memoryEgress(egressIds)
  const logs: string[] = []
  const deps: SweeperDeps = {
    db,
    sandbox,
    egress: proxies.egress,
    keepDays: 7,
    hasWorkspaceAgent: () => true,
    now: () => NOW,
    log: (message) => logs.push(message),
    ...extra,
  }
  return { sandbox, proxies, logs, deps }
}

describe("the sweeper", () => {
  // The volume of a failed run fills the disk for ever, or it goes before the
  // owner can retry from it (criterion 45). The disk fills with the
  // workspaces of succeeded runs, which a follow-up keeps.
  test("removes a kept volume after its keep time, and keeps it before", async () => {
    const old = await newRun("failed")
    const done = await newRun("succeeded")
    const young = await newRun("cancelled")
    const { sandbox, proxies, deps } = setup([old, done, young])
    for (const runId of [old, done, young]) {
      await sandbox.create(runId, spec)
      await sandbox.removeContainer(runId)
      await row(runId)
    }
    await keepWorkspace(db, old, daysFromNow(-1))
    await keepWorkspace(db, done, daysFromNow(-1))
    await keepWorkspace(db, young, daysFromNow(1))

    await sweep(deps)

    for (const runId of [old, done]) {
      expect(left(sandbox, runId)).toBe("nothing")
      expect(await getWorkspace(db, runId)).toMatchObject({
        state: "removed",
        removedReason: "keep_time",
      })
    }
    expect(left(sandbox, young)).toBe("volume")
    expect((await getWorkspace(db, young))?.state).toBe("kept")
    expect([...proxies.left]).toEqual([])
  })

  // A full disk holds every new run for days, or early removal takes a
  // volume that a run works in or that a follow-up is about to copy.
  test("at low disk, removes the oldest kept volume of a succeeded run first, until the disk has room, and never a live or a held one", async () => {
    const GIB = 1024 ** 3
    const failedOldest = await newRun("failed")
    const doneOld = await newRun("succeeded")
    const doneNew = await newRun("succeeded")
    const doneLast = await newRun("succeeded")
    const held = await newRun("succeeded")
    const live = await newRun("running")
    const holder = await newRun("queued")
    const runIds = [failedOldest, doneOld, doneNew, doneLast, held, live]
    const heard: string[] = []
    const { sandbox, deps } = setup([], {
      minFreeDiskGb: 4,
      onWorkspaceChange: (runId) => {
        heard.push(runId)
      },
    })
    // Each removal frees 2 GB.
    let free = 1 * GIB
    sandbox.setFreeDisk(free)
    const removed: string[] = []
    const freeing = {
      ...sandbox,
      async remove(runId: string) {
        removed.push(runId)
        await sandbox.remove(runId)
        free += 2 * GIB
        sandbox.setFreeDisk(free)
      },
    }
    for (const runId of runIds) {
      await sandbox.create(runId, spec)
      await row(runId)
    }
    await keepWorkspace(db, failedOldest, daysFromNow(-3))
    await keepWorkspace(db, held, daysFromNow(-2))
    await keepWorkspace(db, doneOld, daysFromNow(1))
    await keepWorkspace(db, doneNew, daysFromNow(2))
    await keepWorkspace(db, doneLast, daysFromNow(3))
    await db.query("UPDATE workspaces SET held_by = $1 WHERE run_id = $2", [
      holder,
      held,
    ])

    await freeDisk({ ...deps, sandbox: freeing })

    // 1 GB, then 3 GB, then 5 GB: two removals give the disk its room.
    expect(removed).toEqual([doneOld, doneNew])
    // An open run page shows the removal.
    expect(heard).toEqual([doneOld, doneNew])
    for (const runId of [doneOld, doneNew]) {
      expect(await getWorkspace(db, runId)).toMatchObject({
        state: "removed",
        removedReason: "disk",
      })
    }
    for (const runId of [failedOldest, doneLast, held]) {
      expect((await getWorkspace(db, runId))?.state).toBe("kept")
    }
    expect((await getWorkspace(db, live))?.state).toBe("live")
  })

  // A container or a proxy that nothing knows holds memory and disk until an
  // owner finds it by hand (criterion 45).
  test("removes the containers, volumes and proxies of runs with no run row", async () => {
    const orphan = crypto.randomUUID()
    // A name that is not a run id of the database must not stop the sweep.
    const odd = "not-a-uuid"
    const proxyOnly = crypto.randomUUID()
    const { sandbox, proxies, deps } = setup([orphan, proxyOnly])
    await sandbox.create(orphan, spec)
    await sandbox.create(odd, spec)

    await sweep(deps)

    expect(await sandbox.list()).toEqual([])
    expect([...proxies.left]).toEqual([])
  })

  // The sweeper destroys the work of a run that waits for the owner, or of a
  // run that runs.
  test("leaves the workspace of a run that has not ended", async () => {
    const runIds = [
      await newRun("queued"),
      await newRun("running"),
      await newRun("waiting"),
    ]
    const { sandbox, proxies, deps } = setup(runIds)
    for (const runId of runIds) {
      await sandbox.create(runId, spec)
      await row(runId)
    }

    await sweep(deps)

    for (const runId of runIds) {
      expect(left(sandbox, runId)).toBe("container+volume")
      expect((await getWorkspace(db, runId))?.state).toBe("live")
    }
    expect([...proxies.left].toSorted()).toEqual([...runIds].toSorted())
  })

  // The service stops between the end of a run and the removal of its sandbox.
  // The row stays `live`, and the container runs for ever.
  test("ends the live workspace of an ended run as its end would have", async () => {
    const done = await newRun("succeeded")
    const broken = await newRun("failed")
    const { sandbox, proxies, deps } = setup([done, broken])
    for (const runId of [done, broken]) {
      await sandbox.create(runId, spec)
      await row(runId)
    }

    await sweep(deps)

    // A succeeded run keeps its volume too, for a follow-up.
    for (const runId of [done, broken]) {
      expect(left(sandbox, runId)).toBe("volume")
      const kept = await getWorkspace(db, runId)
      expect(kept?.state).toBe("kept")
      expect(kept?.keepUntil).toEqual(daysFromNow(7))
    }
    expect([...proxies.left]).toEqual([])
  })

  // Bug: an open run page showed the sandbox as kept after the sweeper removed the
  // volume, until a reload.
  test("tells the run page of each workspace that it ends or removes, and of no other", async () => {
    const ended = await newRun("succeeded")
    const expired = await newRun("failed")
    const young = await newRun("cancelled")
    const mine = [ended, expired, young]
    const heard: string[] = []
    const { sandbox, deps } = setup([], {
      // The database is shared, so the sweep also sees rows that an earlier
      // test left. Only the runs of this test count.
      onWorkspaceChange: (runId) => {
        if (mine.includes(runId)) heard.push(runId)
      },
    })
    for (const runId of mine) {
      await sandbox.create(runId, spec)
      await row(runId)
    }
    await keepWorkspace(db, expired, daysFromNow(-1))
    await keepWorkspace(db, young, daysFromNow(1))

    await sweep(deps)

    expect(heard).toEqual([ended, expired])
  })

  // A container of an ended run stays, or its removal takes the kept volume
  // with it.
  test("removes a leftover of an ended run, and keeps a volume that is still in its keep time", async () => {
    const kept = await newRun("failed")
    const removed = await newRun("succeeded")
    const noRow = await newRun("failed")
    const { sandbox, proxies, deps } = setup([kept, removed, noRow])
    for (const runId of [kept, removed, noRow]) {
      await sandbox.create(runId, spec)
    }
    await row(kept)
    await keepWorkspace(db, kept, daysFromNow(3))
    await row(removed)
    await markWorkspaceRemoved(db, removed)

    await sweep(deps)

    expect(left(sandbox, kept)).toBe("volume")
    expect(left(sandbox, removed)).toBe("nothing")
    expect(left(sandbox, noRow)).toBe("nothing")
    expect([...proxies.left]).toEqual([])
  })

  // Bug: "the sweeper removes the mirror refs of a run that waits on the
  // owner, or of a failed run in its keep time, so its approved pr.open can
  // never run". And the refs of every other run stay for ever.
  test("keeps the mirror refs of a live or kept workspace only", async () => {
    const waiting = await newRun("waiting")
    const failed = await newRun("failed")
    const expired = await newRun("cancelled")
    const done = await newRun("succeeded")
    const unknown = crypto.randomUUID()
    await row(waiting)
    await row(failed)
    await keepWorkspace(db, failed, daysFromNow(3))
    await row(expired)
    await keepWorkspace(db, expired, daysFromNow(-1))
    await row(done)
    await markWorkspaceRemoved(db, done)
    const all = [waiting, failed, expired, done, unknown]
    let kept: string[] = []
    const { deps } = setup([], {
      mirrors: {
        async forget(keep) {
          kept = [...(await keep(all))]
          return all.length - kept.length
        },
      },
    })

    await sweep(deps)

    expect(kept.toSorted()).toEqual([waiting, failed].toSorted())
  })

  // One volume that Podman cannot remove keeps every other volume on the disk.
  test("goes on after one removal that fails, and tries it again at the next sweep", async () => {
    const stuck = crypto.randomUUID()
    const other = crypto.randomUUID()
    const { sandbox, logs, deps } = setup()
    await sandbox.create(stuck, spec)
    await sandbox.create(other, spec)
    let broken = true
    const failing = {
      ...sandbox,
      remove: async (runId: string) => {
        if (broken && runId === stuck) throw new Error("volume is in use")
        await sandbox.remove(runId)
      },
    }

    await sweep({ ...deps, sandbox: failing })

    expect(left(sandbox, other)).toBe("nothing")
    expect(left(sandbox, stuck)).toBe("container+volume")
    expect(logs.join("\n")).toContain(stuck)

    broken = false
    await sweep({ ...deps, sandbox: failing })
    expect(left(sandbox, stuck)).toBe("nothing")
  })

  // A service with no workspace agent, on a database with no workspace, calls
  // Podman each hour. It can remove the sandboxes of another service of the
  // same account, and it logs errors on a host with no Podman.
  test("calls nothing with no workspace agent and no workspace row", async () => {
    await db.query("DELETE FROM workspaces")
    const foreign = crypto.randomUUID()
    const { sandbox, proxies, deps } = setup([foreign], {
      hasWorkspaceAgent: () => false,
    })
    await sandbox.create(foreign, spec)

    await sweep(deps)

    expect(left(sandbox, foreign)).toBe("container+volume")
    expect([...proxies.left]).toEqual([foreign])

    // A row of an agent that the owner removed from the code still counts.
    const gone = await newRun("failed")
    await row(gone)
    await keepWorkspace(db, gone, daysFromNow(1))
    await sweep(deps)
    expect(left(sandbox, foreign)).toBe("nothing")
  })

  // The sweeper runs only at the start, so a leftover stays until the next
  // restart of the service (criterion 45).
  test("sweeps at once, and again after each interval, until it stops", async () => {
    const first = crypto.randomUUID()
    const later = crypto.randomUUID()
    const { sandbox, deps } = setup()
    await sandbox.create(first, spec)

    const sweeper = startSweeper({ ...deps, intervalMs: 20 })
    try {
      await waitFor(() => sandbox.state(first) === undefined, "the first sweep")
      await sandbox.create(later, spec)
      await waitFor(() => sandbox.state(later) === undefined, "a later sweep")
    } finally {
      await sweeper.stop()
    }
  })
})

async function waitFor(check: () => boolean, what: string) {
  const deadline = Date.now() + 10_000
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`Timed out: ${what}`)
    await Bun.sleep(5)
  }
}
