// `GET /v1/info` of the hub (sign-in spec 5.9, protocol spec 5.10): what the
// hub is, which the pairing page and a runner read before they hold a
// credential. So the path is public, and it gives no data of a thread.

import { PROTOCOL_VERSION, type SourceInfo } from "@jrnxf/agents/chat/protocol"
import { hostname } from "node:os"

import { ensureHubId } from "../../db/access"
import { json, type Route } from "../router"

import type { Db } from "../../db/pool"

export function infoRoutes(deps: { db: Db }): Route[] {
  // The name of the host, as a runner gives the name of its Mac when it has
  // no computer name.
  const name = hostname()
  // The id never changes while the service runs, so it is read once. A read
  // that fails is read again by the next request.
  let hubId: Promise<string> | undefined
  const idOf = () => {
    hubId ??= ensureHubId(deps.db).catch((error: unknown) => {
      hubId = undefined
      throw error
    })
    return hubId
  }
  return [
    {
      method: "GET",
      path: "/v1/info",
      public: true,
      handler: async () =>
        json({
          kind: "hub",
          id: await idOf(),
          name,
          versions: { min: PROTOCOL_VERSION, max: PROTOCOL_VERSION },
        } satisfies SourceInfo),
    },
  ]
}
