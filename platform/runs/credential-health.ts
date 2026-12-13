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

import type { NewApproval } from "../db/approvals"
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

/** The name of the credential of a pool, in the words of the owner. */
export function credentialName(pool: Pool): string {
  return pool === "plan" ? "plan token" : "API key"
}

/** The reason sentence of a run that waits for its pool (spec 4.3). */
export function credentialHoldSentence(pool: Pool): string {
  return `Waits for a working ${credentialName(pool)}.`
}

/**
 * The typed cause of the hold of a run of a paused pool (spec 4.3). Its
 * class is credential, so the failure view shows "Fix the credential".
 */
export function credentialHoldCause(pause: CredentialPause): FailureCause {
  return {
    layer: "model_api",
    status: pause.status,
    errorType: pause.errorType,
    upstreamRequestId: pause.upstreamRequestId,
    requestId: null,
    limits: [],
  }
}

/**
 * The approval of a live run that got a 401 (spec 4.4). It has no resume
 * time: the resume of the pool approves it.
 */
export function credentialApproval(pool: Pool): NewApproval {
  const name = credentialName(pool)
  return {
    kind: "budget",
    toolName: "budget",
    toolUseId: "budget:credential",
    input: { budget: "credential", pool },
    matchKey: "budget:credential",
    reason: null,
    question: `The model API refused the ${name}. Resume this run?`,
    effect: `The service resumes the run on the same session when the ${name} works again. Approve to resume it now. Deny to stop the run.`,
    fields: [],
    body: null,
    calls: 1,
  }
}
