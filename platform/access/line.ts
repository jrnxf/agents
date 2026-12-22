// The checks of the sign-in spec on the line of a runner (sign-in spec 5.8,
// issue 12). The line server of the hub copy spec (platform/hub/line.ts)
// calls them through its two seams: `LineCheck` on `hello`, and
// `JoinConnections` for each open line. `lineSeams` gives both, and the
// service sets them where it makes the line server (platform/main.ts).
//
// The three checks of spec 5.8, and where each one runs:
// 1. The upgrade carries a valid runner credential. The guard checks it
//    before the upgrade (platform/http/guards.ts, sign-in issue 04): no
//    credential or a bad one gets 401 `signin_required`, and a device
//    credential gets 403 `credential_kind`. The line route is the one route
//    with `runnerPath` that opens a line.
// 2. The runner id of `hello` is the id bound to the credential: `lineCheck`
//    below. Else the line closes with 4403 `runner_mismatch` (hub copy spec
//    5.2 gives the code).
// 3. Each frame acts only for that runner. The line server passes the runner
//    of the `welcome` to each frame, never a runner id from the frame, and
//    the copy store refuses a frame for a thread of another runner
//    (protocol spec 5.7, `refuseOwner` of chat/protocol/copy.ts).
//
// A removal of the credential closes the line through the map of
// connections.ts, also when another process removes it. The next upgrade
// then gets 401 from the guard. Nothing here logs a credential.

import { LINE_CLOSE } from "@jrnxf/agents/chat/protocol"

import { connections, type Connections } from "./connections"

import type { JoinConnections, LineCheck, LineServerOptions } from "../hub/line"

/**
 * The `hello` check: the credential is a runner credential, and the runner
 * id of `hello` is the id bound to it. Else the line closes with
 * `runner_mismatch` and gets no `welcome`.
 */
export const lineCheck: LineCheck = (credential, hello) => {
  const bound = credential.kind === "runner" ? credential.runnerId : null
  return bound !== null && bound === hello.runner
    ? { ok: true }
    : { ok: false, close: LINE_CLOSE.runnerMismatch }
}

/**
 * Joins each open line to the map of open connections, under the id of its
 * credential. A removal closes the line with `signin_required` at once.
 */
export function joinLine(map: Connections = connections): JoinConnections {
  return (credentialId, close) => map.join(credentialId, close)
}

/** The two seams of the line server, with the checks of the sign-in spec. */
export function lineSeams(
  map: Connections = connections,
): Required<Pick<LineServerOptions, "check" | "connections">> {
  return { check: lineCheck, connections: joinLine(map) }
}
