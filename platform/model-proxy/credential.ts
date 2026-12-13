// How a request to the model API carries the credential of a pool. The model
// proxy and the resume check of the credential health spec (4.5) both call
// it, so the check sends the credential as a run does.

import { MODEL_API_HOST } from "../sandbox/hosts"

import type { Pool } from "../define"

/** The beta header that a plan token needs (M4 3.1). */
export const OAUTH_BETA = "oauth-2025-04-20"

/** The origin of the model API. */
export const MODEL_API_ORIGIN = `https://${MODEL_API_HOST}`

export type ModelCredential = {
  header: "authorization" | "x-api-key"
  value: string
}

/** The credential of a pool: the plan token is a bearer token. */
export function credentialOf(pool: Pool, value: string): ModelCredential {
  return pool === "plan"
    ? { header: "authorization", value }
    : { header: "x-api-key", value }
}

/**
 * Sets the credential headers of a request. A plan token adds its beta to
 * `betas`, which then go out as one anthropic-beta header.
 */
export function setCredentialHeaders(
  headers: Headers,
  credential: ModelCredential,
  betas: readonly string[] = [],
): void {
  const all = [...betas]
  if (credential.header === "authorization") {
    if (!all.includes(OAUTH_BETA)) all.push(OAUTH_BETA)
    headers.set("authorization", `Bearer ${credential.value}`)
  } else {
    headers.set("x-api-key", credential.value)
  }
  if (all.length > 0) headers.set("anthropic-beta", all.join(","))
}
