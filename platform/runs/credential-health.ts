// The credential health of the pools (credential health spec 4.2). A 401 of
// the model API to the credential of a pool pauses the pool. The open pauses
// live in Postgres, so a restart keeps them, and in memory, so the claim of a
// run reads them with no database call. Each write goes to Postgres first,
// then to memory.

import { cheapestModel } from "../budget/prices"
import {
  closeCredentialPause,
  listOpenCredentialPauses,
  openCredentialPause,
  storeCredentialCheck,
  type CredentialPause,
} from "../db/credential-pauses"
import {
  credentialOf,
  MODEL_API_ORIGIN,
  setCredentialHeaders,
} from "../model-proxy/credential"
import { statusOf } from "./error-status"

import type { NewApproval } from "../db/approvals"
import type { Db } from "../db/pool"
import type { Pool } from "../define"
import type { FailureCause } from "./failure-cause"

export type { CredentialPause } from "../db/credential-pauses"

/** What a resume check found. */
export type CheckResult = {
  pool: Pool
  /** The open pause after the check, or null when the pool runs. */
  paused: CredentialPause | null
  /** The HTTP status of the check, "error", or null when none ran. */
  result: string | null
}

/** A change of a pause, for the executor and the console. */
export type CredentialChange =
  | { type: "paused"; pause: CredentialPause }
  | { type: "checked"; pause: CredentialPause }
  | {
      type: "resumed"
      pause: CredentialPause
      by: "check" | "owner"
      at: Date
    }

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
  /**
   * Runs the resume check now: one call to the model API with the
   * credential of the pool. Only a 2xx resumes the pool. A second call
   * while one runs gets the same answer.
   */
  check(pool: Pool, by: "check" | "owner"): Promise<CheckResult>
  /** Checks each paused pool. Never throws. */
  checkAll(): Promise<void>
  /** Reads the open pauses at the start of the service. */
  recover(): Promise<void>
  subscribe(listener: (change: CredentialChange) => void): () => void
  close(): void
}

export type CredentialHealthDeps = {
  db: Db
  /** The credential of each pool. A pool with none never passes a check. */
  credentials: { planToken?: string; apiKey?: string }
  /** The origin of the model API. Default: https://api.anthropic.com. */
  upstream?: string
  fetch?: (request: Request) => Promise<Response>
  /** The time limit of one check. Default 10 seconds. */
  timeoutMs?: number
  /** The time between two checks while a pool is paused. Default 30m. */
  checkEveryMs?: number
  now?: () => Date
  log?: (message: string) => void
}

/** The body of the check: a count of tokens makes no model output. */
const checkBody = JSON.stringify({
  model: cheapestModel,
  messages: [{ role: "user", content: "ok" }],
})

export function createCredentialHealth(
  deps: CredentialHealthDeps,
): CredentialHealth {
  const { db } = deps
  const now = deps.now ?? (() => new Date())
  const log = deps.log ?? ((message: string) => console.warn(message))
  const send = deps.fetch ?? ((request: Request) => fetch(request))
  const upstream = (deps.upstream ?? MODEL_API_ORIGIN).replace(/\/+$/, "")
  const timeoutMs = deps.timeoutMs ?? 10_000
  const checkEveryMs = deps.checkEveryMs ?? 30 * 60_000
  const open = new Map<Pool, CredentialPause>()
  const listeners = new Set<(change: CredentialChange) => void>()
  const running = new Map<Pool, Promise<CheckResult>>()
  let timer: ReturnType<typeof setInterval> | null = null
  let closed = false

  function emit(change: CredentialChange): void {
    for (const listener of listeners) {
      try {
        listener(change)
      } catch (error) {
        log(`A credential listener failed: ${describeError(error)}`)
      }
    }
  }

  // One timer while any pool is paused. A token changes only with a
  // restart, so the timer heals only a 401 that the API sent in error.
  function arm(): void {
    if (closed) return
    if (open.size === 0) {
      if (timer !== null) clearInterval(timer)
      timer = null
      return
    }
    if (timer !== null) return
    timer = setInterval(() => void checkAll(), checkEveryMs)
    timer.unref?.()
  }

  async function reload(): Promise<void> {
    const pauses = await listOpenCredentialPauses(db)
    open.clear()
    for (const pause of pauses) open.set(pause.pool, pause)
    arm()
  }

  // The HTTP status of one call, or "error" for no answer in time.
  async function call(pool: Pool): Promise<string> {
    const value =
      pool === "plan" ? deps.credentials.planToken : deps.credentials.apiKey
    if (value === undefined || value === "") return "missing"
    const headers = new Headers({
      "anthropic-version": "2023-06-01",
      "content-type": "application/json",
    })
    setCredentialHeaders(headers, credentialOf(pool, value))
    try {
      const reply = await send(
        new Request(`${upstream}/v1/messages/count_tokens`, {
          method: "POST",
          headers,
          body: checkBody,
          signal: AbortSignal.timeout(timeoutMs),
        }),
      )
      // The body is not read: only the status counts.
      await reply.body?.cancel().catch(() => undefined)
      return String(reply.status)
    } catch (error) {
      // The message of a fetch error holds no header, so no credential.
      log(
        `The ${credentialName(pool)} check got no answer: ${describeError(error)}`,
      )
      return "error"
    }
  }

  async function runCheck(
    pool: Pool,
    by: "check" | "owner",
  ): Promise<CheckResult> {
    const pause = open.get(pool)
    if (pause === undefined) return { pool, paused: null, result: null }
    const result = await call(pool)
    const at = now()
    if (/^2\d\d$/.test(result)) {
      if (await closeCredentialPause(db, pause.id, { at, by })) {
        if (open.get(pool)?.id === pause.id) open.delete(pool)
        arm()
        emit({ type: "resumed", pause, by, at })
      }
      return { pool, paused: open.get(pool) ?? null, result }
    }
    const stored = await storeCredentialCheck(db, pause.id, { at, result })
    if (stored === null) {
      // Another process closed it.
      await reload()
      return { pool, paused: open.get(pool) ?? null, result }
    }
    open.set(pool, stored)
    emit({ type: "checked", pause: stored })
    return { pool, paused: stored, result }
  }

  function check(pool: Pool, by: "check" | "owner"): Promise<CheckResult> {
    const busy = running.get(pool)
    if (busy !== undefined) return busy
    const work = runCheck(pool, by).finally(() => running.delete(pool))
    running.set(pool, work)
    return work
  }

  async function checkAll(): Promise<void> {
    await Promise.all(
      [...open.keys()].map((pool) =>
        check(pool, "check").catch((error: unknown) => {
          log(
            `The ${credentialName(pool)} check failed: ${describeError(error)}`,
          )
        }),
      ),
    )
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
      arm()
      emit({ type: "paused", pause: opened })
      return true
    },
    check,
    checkAll,
    recover: reload,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    close() {
      closed = true
      if (timer !== null) clearInterval(timer)
      timer = null
      listeners.clear()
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

function describeError(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  return text.split("\n")[0] ?? text
}
