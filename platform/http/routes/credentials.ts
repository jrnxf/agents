import { countCredentialWaiting } from "../../db/credential-pauses"
import { credentialVariables } from "../../runtime/env"
import { HttpError, json, type Route } from "../router"

import type { Db } from "../../db/pool"
import type { Pool } from "../../define"
import type {
  CredentialHealth,
  CredentialPause,
} from "../../runs/credential-health"
import type {
  ApiCredentialPause,
  CredentialCheckResponse,
  CredentialsResponse,
} from "../api-types"

type CredentialDeps = {
  db: Db
  credentialHealth: Pick<CredentialHealth, "paused">
}

async function toApi(
  db: Db,
  pause: CredentialPause,
): Promise<ApiCredentialPause> {
  return {
    pool: pause.pool,
    variable: credentialVariables[pause.pool],
    pausedAt: pause.pausedAt.toISOString(),
    status: pause.status,
    runId: pause.runId,
    waiting: await countCredentialWaiting(db, pause.pool),
    checkedAt: pause.checkedAt?.toISOString() ?? null,
    checkResult: pause.checkResult,
  }
}

/**
 * The open pauses, plan first: the body of GET /api/credentials and of the
 * `credentials` frame of /api/events.
 */
export async function openCredentialPauses(
  deps: CredentialDeps,
): Promise<ApiCredentialPause[]> {
  const pauses = (["plan", "api"] as const).flatMap((pool) => {
    const pause = deps.credentialHealth.paused(pool)
    return pause === null ? [] : [pause]
  })
  return Promise.all(pauses.map((pause) => toApi(deps.db, pause)))
}

// The paused pools (credential health spec 4.5, 4.7). GET lists the open
// pauses for the console banner and `agents runs list`. POST runs the
// resume check now, for the "Check now" button. The check waits at most
// 10s, under the idle timeout of the server.
export function credentialRoutes(deps: {
  db: Db
  credentialHealth: Pick<CredentialHealth, "paused" | "check">
}): Route[] {
  return [
    {
      method: "GET",
      path: "/api/credentials",
      // `agents runs list` from a machine that is not trusted (guards.ts).
      acceptsRunsToken: true,
      handler: async () => {
        const body: CredentialsResponse = {
          pools: await openCredentialPauses(deps),
        }
        return json(body)
      },
    },
    {
      method: "POST",
      path: "/api/credentials/:pool/check",
      handler: async ({ params }) => {
        const pool = poolOf(params.pool)
        const checked = await deps.credentialHealth.check(pool, "owner")
        const body: CredentialCheckResponse = {
          pause:
            checked.paused === null
              ? null
              : await toApi(deps.db, checked.paused),
          result: checked.result,
        }
        return json(body)
      },
    },
  ]
}

function poolOf(value: string | undefined): Pool {
  if (value === "plan" || value === "api") return value
  throw new HttpError(404, "not_found", "The pool is plan or api.")
}
