import { countCredentialWaiting } from "../../db/credential-pauses"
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

// The paused pools (credential health spec 4.5, 4.7). GET lists the open
// pauses for the console banner. POST runs the resume check now, for the
// "Check now" button. The check waits at most 10s, under the idle timeout
// of the server.
export function credentialRoutes(deps: {
  db: Db
  credentialHealth: Pick<CredentialHealth, "paused" | "check">
}): Route[] {
  async function toApi(pause: CredentialPause): Promise<ApiCredentialPause> {
    return {
      pool: pause.pool,
      variable:
        pause.pool === "plan" ? "CLAUDE_CODE_OAUTH_TOKEN" : "ANTHROPIC_API_KEY",
      pausedAt: pause.pausedAt.toISOString(),
      status: pause.status,
      runId: pause.runId,
      waiting: await countCredentialWaiting(deps.db, pause.pool),
      checkedAt: pause.checkedAt?.toISOString() ?? null,
      checkResult: pause.checkResult,
    }
  }

  return [
    {
      method: "GET",
      path: "/api/credentials",
      handler: async () => {
        const pauses = (["plan", "api"] as const).flatMap((pool) => {
          const pause = deps.credentialHealth.paused(pool)
          return pause === null ? [] : [pause]
        })
        const body: CredentialsResponse = {
          pools: await Promise.all(pauses.map(toApi)),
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
          pause: checked.paused === null ? null : await toApi(checked.paused),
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
