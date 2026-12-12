// The credential health of the pools (credential health spec 4.2). A 401 of
// the model API to the credential of a pool pauses the pool. The open pauses
// live in Postgres, so a restart keeps them, and in memory, so the claim of a
// run reads them with no database call. Each write goes to Postgres first,
// then to memory.

import {
  listOpenCredentialPauses,
  openCredentialPause,
  type CredentialPause,
} from "../db/credential-pauses"
import { statusOf } from "./error-status"

import type { Db } from "../db/pool"
import type { Pool } from "../define"
import type { FailureCause } from "./failure-cause"

export type { CredentialPause } from "../db/credential-pauses"

export type CredentialHealth = {
  /** The open pause of a pool, or null. Sync: read from memory. */
  paused(pool: Pool): CredentialPause | null
  /**
   * Opens a pause of a pool, from the run whose cause is a credential
   * refusal. Returns false when the pool was paused already.
   */
  pause(
    pool: Pool,
    from: { runId: string; cause: FailureCause },
  ): Promise<boolean>
  /** Reads the open pauses at the start of the service. */
  recover(): Promise<void>
  close(): void
}

export function createCredentialHealth(deps: { db: Db }): CredentialHealth {
  const { db } = deps
  const open = new Map<Pool, CredentialPause>()

  async function reload(): Promise<void> {
    const pauses = await listOpenCredentialPauses(db)
    open.clear()
    for (const pause of pauses) open.set(pause.pool, pause)
  }

  return {
    paused: (pool) => open.get(pool) ?? null,
    async pause(pool, { runId, cause }) {
      // The status of the refusal: 401, also for an authentication_error
      // event inside a 200 stream. Its error type keeps that fact.
      const refused = statusOf(cause)
      const status = typeof refused === "number" ? refused : 401
      const opened = await openCredentialPause(db, {
        pool,
        runId,
        status,
        errorType: cause.errorType,
        upstreamRequestId: cause.upstreamRequestId,
      })
      if (opened === null) {
        // Another 401 opened it first. Memory may miss it when another
        // process opened it.
        if (!open.has(pool)) await reload()
        return false
      }
      open.set(pool, opened)
      return true
    },
    recover: reload,
    close() {
      open.clear()
    },
  }
}
