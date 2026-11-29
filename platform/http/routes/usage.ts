import type { Registry } from "@/platform/registry"

import { readUsage, type UsageSettings } from "../../budget/samples"
import type { Db } from "../../db/pool"
import type { Executor } from "../../runs/executor"
import type { UsageResponse } from "../api-types"
import { json, type Route } from "../router"

// GET /api/usage (spec 5.10, 5.14): the plan windows, the API credits of the
// month and the budget of each agent. It reads the store and the spend of the live
// streams, so the budgets show what the enforcer counts. It works with no
// live run and with no sample yet.
export function usageRoutes(deps: {
  db: Db
  registry: Registry
  /** The live streams add their spend to the stored sums. */
  executor?: Pick<Executor, "liveSpend">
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
          now(),
          deps.executor?.liveSpend
        )
        return json(body)
      },
    },
  ]
}
