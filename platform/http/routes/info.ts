// `GET /v1/info` of the hub (sign-in spec 5.9, protocol spec 5.10): what the
// hub is, which the pairing page and a runner read before they hold a
// credential. So the path is public, and it gives no data of a thread.

import { PROTOCOL_VERSION, type SourceInfo } from "@jrnxf/tiller/chat/protocol"

import { hubIdReader } from "../../db/access"
import { json, type Route } from "../router"

import type { Db } from "../../db/pool"

export function infoRoutes(deps: { db: Db }, publicOrigin: string): Route[] {
  // The host of PUBLIC_ORIGIN, never the name of the machine: the path is
  // public, and the origin is what a client already knows.
  const name = new URL(publicOrigin).hostname
  const idOf = hubIdReader(deps.db)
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
