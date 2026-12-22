// The checks of the runner on its line to the hub (sign-in spec 5.8, issue
// 13). The line client of the hub copy spec (hub copy issue 04) calls them.
//
// - `welcome` must name the id of the hub in `hub.json`, exactly. Else the
//   runner closes the line and reports `refused` with `hub_mismatch`: a URL
//   that now points to another server cannot feed it commands.
// - A 401 on the upgrade, or a close with 4401, means the hub removed the
//   runner or its credential ended. The runner stops its tries for good
//   and reports `refused` with `signin_required`. Its threads stay.
// - A 403 `forbidden` on the upgrade is the peer rule of the guard of the
//   hub, not a removal. The runner tries again with the backoff of the line
//   client and reports nothing new.
//
// Each refusal drops the credential from `hub.json` (`pairing.ts`), so the
// runner sends it nowhere until the owner pairs it again.
import type { LineWelcome } from "@jrnxf/agents/chat/protocol"

import type { HubPairing, PairedFile } from "./pairing"

/** What the line client does after an answer of the hub. */
export type LineNext =
  /** Stop all tries: `GET /v1/hub` now reports `refused`. */
  | "stop"
  /** Connect again with the backoff. */
  | "retry"
  /** Not a sign-in answer: the rules of the line client decide. */
  | "other"

/** The close code of the hub for `signin_required` (hub copy spec 5.2). */
const CLOSE_SIGNIN_REQUIRED = 4401

/**
 * Checks the hub id of `welcome` against the pairing that the line opened
 * with. Returns true when the line may go on. On false the caller closes the
 * line and makes no more tries: `GET /v1/hub` reports `hub_mismatch`.
 */
export async function checkWelcome(
  pairing: HubPairing,
  paired: PairedFile,
  welcome: LineWelcome,
): Promise<boolean> {
  // No case fold and no trim: only the same id is the same hub. A welcome
  // with no id fails too.
  if (typeof welcome.hub === "string" && welcome.hub === paired.hub.id) {
    return true
  }
  await pairing.refuse("hub_mismatch", paired.credentialId)
  return false
}

/**
 * What the line client does after the hub refused the upgrade of the line
 * with this HTTP status.
 */
export async function checkUpgrade(
  pairing: HubPairing,
  paired: PairedFile,
  status: number,
  log: (message: string) => void = console.log,
): Promise<LineNext> {
  if (status === 401) {
    await pairing.refuse("signin_required", paired.credentialId)
    return "stop"
  }
  if (status === 403) {
    log(
      `The hub at ${paired.url} refused the line from this address (403). The runner is still paired, and tries again with the backoff.`,
    )
    return "retry"
  }
  return "other"
}

/**
 * What the line client does after the hub closed an open line with this
 * WebSocket close code.
 */
export async function checkClose(
  pairing: HubPairing,
  paired: PairedFile,
  code: number,
): Promise<LineNext> {
  if (code !== CLOSE_SIGNIN_REQUIRED) return "other"
  await pairing.refuse("signin_required", paired.credentialId)
  return "stop"
}
