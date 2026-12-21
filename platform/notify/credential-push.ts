// The pushes of a paused pool (credential health spec 4.6): one when the
// model API refuses the credential of the pool, one when it works again.
// A push holds no part of the error text and never the credential.

import { shortDuration } from "../duration"
import { credentialVariables } from "../runtime/env"

import type { CredentialPause } from "../db/credential-pauses"
import type { Pool } from "../define"

export type CredentialPush = { title: string; body: string; url: string }

// The banner of the Agents screen lists each run that waits.
const overviewUrl = "/agents"

const names = {
  plan: { credential: "Plan token", runs: "plan" },
  api: { credential: "API key", runs: "API" },
} as const satisfies Record<Pool, { credential: string; runs: string }>

/** The push of the run whose 401 paused its pool. */
export function pausePush(
  pause: Pick<CredentialPause, "pool" | "status">,
  run: { agentId: string; runNumber: number },
): CredentialPush {
  const name = names[pause.pool]
  return {
    title: `${name.credential} refused: ${name.runs} agents stopped`,
    body: `The model API answered ${pause.status} to run ${run.runNumber} of ${run.agentId}. New ${name.runs} runs wait. Put a new ${credentialVariables[pause.pool]} in the deploy vault and deploy.`,
    url: overviewUrl,
  }
}

/** The push of a pool that works again. */
export function resumePush(
  pause: Pick<CredentialPause, "pool" | "pausedAt">,
  at: Date,
  waiting: { runs: number; agents: readonly string[] },
): CredentialPush {
  const stopped = `The pool was stopped for ${shortDuration(
    at.getTime() - pause.pausedAt.getTime(),
  )}.`
  const runs = waiting.runs
  const agents = waiting.agents.length
  const sentence =
    runs === 0
      ? "No run waited."
      : `${runs} ${runs === 1 ? "run" : "runs"} of ${agents} ${
          agents === 1 ? "agent" : "agents"
        } ${runs === 1 ? "goes" : "go"} on.`
  return {
    title: `${names[pause.pool].credential} works again`,
    body: `${sentence} ${stopped}`,
    url: overviewUrl,
  }
}
