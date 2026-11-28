import type { Registry } from "@/platform/registry"

import { readUsage, type UsageSettings } from "../../budget/samples"
import type { Db } from "../../db/pool"
import type { UsageResponse } from "../api-types"
import { json, type Route } from "../router"

// GET /api/usage (spec 5.10, 5.14): the plan windows, the API credits of the
// month and the budget of each agent. It reads only the store, so it works
// with no live run and with no sample yet.
export function usageRoutes(deps: {
  db: Db
  registry: Registry
  settings: UsageSettings
  now?: () => Date
}): Route[] {
  const now = deps.now ?? (() => new Date())
  return [
    {
      method: "GET",
      path: "/api/usage",
      handler: async () => {
        const body: UsageResponse = await readUsage(
          deps.db,
          deps.registry,
          deps.settings,
          now()
        )
        return json(body)
      },
    },
  ]
}
