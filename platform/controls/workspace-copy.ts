// The check that the workspace of an ended run can be copied: for a retry
// from the failed step (spec 5.8) and for a follow-up (interactive session
// 5.2). The executor makes the copy at the first start of the new run. This
// check only says if the copy can work:
//
// - The volume must be there. After the keep time it is gone.
// - The volume must fit the disk limit of the agent now. A copy over the
//   limit fails at the first measure of its run (M4 6.9), so it would fail
//   again at once. A raise of `limits.diskGb` in the run profile lets it pass.
//
// The owner waits for the check, so each Podman command of it has a time
// limit. A command that passes it is killed, and the request fails with no
// run.

import { getWorkspace } from "../db/workspaces"
import { copyRunProfile } from "../profile/run"
import { LIST_LIMIT_MS, MEASURE_LIMIT_MS, type Sandbox } from "../sandbox"

import type { Db } from "../db/pool"
import type { RunRecord } from "../db/runs"
import type { Registry } from "../registry"

export const GIB = 1024 ** 3

/**
 * True for a volume over the disk limit of its agent. Its copy would fail at
 * the first measure of the new run (M4 6.9).
 */
export function overDiskLimit(bytes: number, diskGb: number): boolean {
  return bytes > diskGb * GIB
}

/** Why a copy cannot work. Each caller words its own message. */
export type CopyRefusal =
  | { reason: "gone" }
  | { reason: "over_limit"; bytes: number; diskGb: number }
  /** Podman failed or did not answer: a later try can work. */
  | { reason: "unavailable"; detail: string }

export class CopyCheckError extends Error {
  readonly refusal: CopyRefusal

  constructor(refusal: CopyRefusal) {
    super(`The workspace cannot be copied: ${refusal.reason}.`)
    this.name = "CopyCheckError"
    this.refusal = refusal
  }
}

export type CopyCheckDeps = {
  db: Db
  /** For the disk limit of the agent of a run with a workspace. */
  registry: Pick<Registry, "getAgent">
  /** The sandboxes of the runs. With none, a workspace cannot be copied. */
  sandbox?: Sandbox
  /** Default: `LIST_LIMIT_MS` and `MEASURE_LIMIT_MS`. */
  limits?: { listMs: number; measureMs: number }
}

function gone(): CopyCheckError {
  return new CopyCheckError({ reason: "gone" })
}

// A Podman error, or no answer in time, says nothing about the volume.
async function podman<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work()
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error)
    throw new CopyCheckError({
      reason: "unavailable",
      detail: text.split("\n")[0] ?? text,
    })
  }
}

/**
 * Throws CopyCheckError when the workspace of the run cannot be copied. A run
 * with no workspace passes, when its agent has none either.
 */
export function createCopyCheck(
  deps: CopyCheckDeps,
): (run: RunRecord) => Promise<void> {
  const { db, registry, sandbox } = deps
  const limits = deps.limits ?? {
    listMs: LIST_LIMIT_MS,
    measureMs: MEASURE_LIMIT_MS,
  }

  return async (run) => {
    const workspace = registry.getAgent(run.agentId)?.workspace
    const row = await getWorkspace(db, run.id)
    if (row === null) {
      // The run failed before its workspace opened, or ran before its agent
      // had one. Its session is not in a volume.
      if (workspace !== undefined) throw gone()
      return
    }
    if (row.state === "removed" || sandbox === undefined) throw gone()
    const from = sandbox
    const list = await podman(() => from.list({ timeLimitMs: limits.listMs }))
    const found = list.some(
      (entry) => entry.kind === "volume" && entry.runId === run.id,
    )
    if (!found) throw gone()
    if (workspace === undefined) return
    // The copy goes to a new run, which takes the current approved profile
    // of the repository (run profile spec 3.3).
    const { diskGb } = (
      await copyRunProfile(
        db,
        row.repository,
        workspace.repository,
        run.repository,
      )
    ).limits
    const bytes = await podman(() =>
      from.volumeBytes(run.id, { timeLimitMs: limits.measureMs }),
    )
    if (overDiskLimit(bytes, diskGb)) {
      throw new CopyCheckError({ reason: "over_limit", bytes, diskGb })
    }
  }
}

/** The size of a volume, in the words of a refusal. */
export function gigabytes(bytes: number): string {
  return `${(bytes / GIB).toFixed(1)} GB`
}
