// The checks of the runner on its line to the hub (sign-in spec 5.8, issue
// 13). The line client of the hub copy spec (hub copy issue 04) calls them.
//
// - Before each connect, `GET /v1/info` of the URL, which carries no
//   credential, must name the id of the hub in `hub.json`. Another id stops
//   the tries with `hub_mismatch` before the credential leaves the Mac. No
//   id (no answer, a redirect, or not a hub) tries again with the backoff.
// - `welcome` must name the id of the hub in `hub.json`, exactly. Else the
//   runner closes the line and reports `refused` with `hub_mismatch`: a URL
//   that now points to another server cannot feed it commands.
// - A `welcome` with no hub id comes from a hub older than the field. The
//   runner closes the line, stops its tries and says "Update the hub", as
//   for a version that it does not speak (thread protocol spec 5.7, hub
//   copy spec 5.4). It keeps its pairing.
// - A 401 on the upgrade, or a close with 4401, means the hub removed the
//   runner or its credential ended. The runner stops its tries for good
//   and reports `refused` with `signin_required`. Its threads stay. A
//   server with another id answers 401 too, as it does not know the
//   credential: when `GET /v1/info` of the URL names another id, the
//   runner reports `hub_mismatch`.
// - A 403 `forbidden` on the upgrade is the peer rule of the guard of the
//   hub, not a removal. The runner tries again with the backoff of the line
//   client and reports nothing new.
//
// Each refusal drops the credential from `hub.json` (`pairing.ts`), so the
// runner sends it nowhere until the owner pairs it again. Each check decides
// first, then records the refusal: a write of `hub.json` that fails is
// logged, and the line stops all the same.
import { lineWelcomeSchema } from "@jrnxf/agents/chat/protocol"

import type { HubPairing, PairedFile, RefusedCode } from "./pairing"

/** What the line client does after an answer of the hub. */
export type LineNext =
  /** Stop all tries: `GET /v1/hub` now reports `refused`. */
  | "stop"
  /**
   * Stop all tries: the URL names another hub. The line halts with
   * `hub_mismatch` whatever `hub.json` could record.
   */
  | "mismatch"
  /** Connect again with the backoff. */
  | "retry"
  /** Not a sign-in answer: the rules of the line client decide. */
  | "other"

/** What the line client does with the first frame of the hub. */
export type WelcomeNext =
  /** The hub is the one of `hub.json`: the line goes on. */
  | "go"
  /** Close the line and stop all tries. */
  | "stop"
  /**
   * Not a `welcome`, or a `welcome` with the right id and a version that
   * this runner speaks that fails its schema for another cause: the caller
   * closes it with 4400, and it never counts as a good `welcome`.
   */
  | "other"

/** The close code of the hub for `signin_required` (hub copy spec 5.2). */
const CLOSE_SIGNIN_REQUIRED = 4401

/**
 * Checks the first frame of the hub, as it came, against the pairing that
 * the line opened with. It gives "stop" for three cases, in this order:
 * - no hub id, or an empty one: an old hub. The pairing stays.
 * - another hub id, of any type and whatever version the frame names:
 *   `GET /v1/hub` reports `hub_mismatch`, and the credential goes.
 * - a version that fails the version rule of `lineWelcomeSchema`: a version
 *   that this runner does not speak (thread protocol spec 5.10). The
 *   pairing stays, and the caller says "Update the hub".
 *
 * A frame that is not a `welcome` is for the line client: "other". So is a
 * `welcome` with the right id and a version that this runner speaks that
 * fails its schema for another cause: the caller closes it with 4400, and it
 * never counts as a good `welcome`.
 *
 * The caller treats a rejected promise of any check here as a stop: it
 * closes the line and makes no more tries.
 */
export async function checkWelcome(
  pairing: HubPairing,
  paired: PairedFile,
  frame: unknown,
  log: (message: string) => void = console.log,
): Promise<WelcomeNext> {
  if (typeof frame !== "object" || frame === null) return "other"
  if (!("type" in frame) || frame.type !== "welcome") return "other"
  // Only a missing or empty id means a hub from before the field. An id of
  // another type is another id: `hub.json` holds a string.
  const hub = "hub" in frame ? frame.hub : undefined
  if (hub === undefined || hub === "") {
    // Its id is not known, so the pairing and its credential stay: the
    // owner updates the hub, and the runner connects after its next start.
    log(
      `The hub at ${paired.url} sent no hub id in its welcome. The runner closed the line and stops its tries. Update the hub.`,
    )
    return "stop"
  }
  // The hub id before the version (sign-in spec 5.8): a server with another
  // id must not keep the credential, whatever version it names. No case
  // fold and no trim: only the same id is the same hub.
  if (hub !== paired.hub.id) {
    await record(pairing, paired, "hub_mismatch", log)
    return "stop"
  }
  if (lineWelcomeSchema.safeParse(frame).success) return "go"
  // The right hub, only of another age: the pairing stays.
  const version = "version" in frame ? frame.version : undefined
  if (!lineWelcomeSchema.shape.version.safeParse(version).success) {
    return "stop"
  }
  return "other"
}

/** What the line client does after `GET /v1/info`, before it connects. */
export type InfoNext =
  /** The URL names the hub of `hub.json`: connect. */
  | "go"
  /** Another hub: stop all tries. `GET /v1/hub` now reports `refused`. */
  | "stop"
  /** No hub id: try again with the backoff, and send no credential. */
  | "retry"

/**
 * Checks the id that `GET /v1/info` of the paired URL named, before the line
 * sends the credential with its upgrade. OpenSSH checks the host key of a
 * server in the same way before it signs in.
 * - the id of `hub.json`: "go". The `welcome` check still runs after the
 *   upgrade, as DNS can change between the two requests.
 * - another id: "stop". The refusal is recorded, and no credential left the
 *   Mac. This also holds after a restart that finds a credential on disk.
 * - no id (no answer, a redirect, or not a hub): "retry" with the backoff,
 *   and the credential stays on the Mac.
 *
 * A server that names the public id of the hub still gets the credential,
 * as it does with the `welcome` check.
 */
export async function checkInfo(
  pairing: HubPairing,
  paired: PairedFile,
  id: string | null,
  log: (message: string) => void = console.log,
): Promise<InfoNext> {
  if (id === paired.hub.id) return "go"
  // No log: a hub that cannot be reached would log at each try, and a
  // refused upgrade tries again with no log line too.
  if (id === null) return "retry"
  await record(pairing, paired, "hub_mismatch", log)
  return "stop"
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
    // The upgrade carried the credential, so a server with another id got
    // it whatever the runner does now. An honest one says who it is: then
    // the owner reads that the URL is wrong, not that the hub removed this
    // Mac. A server that cannot be reached, or that names the id of
    // `hub.json`, gives `signin_required`.
    const id = await pairing.hubIdAt(paired.url)
    const code =
      id !== null && id !== paired.hub.id ? "hub_mismatch" : "signin_required"
    await record(pairing, paired, code, log)
    return code === "hub_mismatch" ? "mismatch" : "stop"
  }
  if (status === 403) {
    // The peer rule and the Host check of the guard both answer 403
    // `forbidden`, so the log names no cause.
    log(
      `The hub at ${paired.url} refused the line (403). The runner is still paired, and tries again with the backoff.`,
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
  log: (message: string) => void = console.log,
): Promise<LineNext> {
  if (code !== CLOSE_SIGNIN_REQUIRED) return "other"
  await record(pairing, paired, "signin_required", log)
  return "stop"
}

/**
 * Records a refusal in `hub.json`. A write that fails does not change the
 * decision: the caller stops the line all the same.
 */
async function record(
  pairing: HubPairing,
  paired: PairedFile,
  code: RefusedCode,
  log: (message: string) => void,
): Promise<void> {
  try {
    await pairing.refuse(code, paired.credential)
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error)
    log(
      `The runner stopped the line (${code}), but could not record it in hub.json: ${text}`,
    )
    if (code === "hub_mismatch") {
      log(
        `Pair this runner with the hub ${paired.hub.name} again, which replaces the credential, or remove this runner on the hub.`,
      )
    }
  }
}
