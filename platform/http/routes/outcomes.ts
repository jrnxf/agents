import { agentHasRuns, emptyOutcomes, readOutcomes } from "../../db/outcomes"
import { HttpError, json, type Route } from "../router"

import type { Db } from "../../db/pool"
import type { Registry } from "../../registry"
import type { AgentOutcomesResponse, OutcomesResponse } from "../api-types"

const DAY_MS = 86_400_000
/** The window when the caller names none: the 7d up to now (run outcomes spec, decision 3). */
const DEFAULT_DAYS = 7
/** The longest window that a caller may ask for. */
const MAX_DAYS = 366

function timeParam(url: URL, name: string): Date | undefined {
  const value = url.searchParams.get(name)
  if (value === null) return undefined
  const time = new Date(value)
  if (Number.isNaN(time.getTime())) {
    throw new HttpError(400, "bad_request", `"${name}" is not an ISO time.`)
  }
  return time
}

/** The window `[from, to)` of the query. `to` defaults to now. */
export function parseWindow(url: URL, now: Date): { from: Date; to: Date } {
  const to = timeParam(url, "to") ?? now
  const from =
    timeParam(url, "from") ?? new Date(to.getTime() - DEFAULT_DAYS * DAY_MS)
  if (from.getTime() >= to.getTime()) {
    throw new HttpError(400, "bad_request", '"from" must be before "to".')
  }
  if (to.getTime() - from.getTime() > MAX_DAYS * DAY_MS) {
    throw new HttpError(400, "bad_request", `A window is ${MAX_DAYS}d at most.`)
  }
  return { from, to }
}

// GET /api/outcomes and GET /api/agents/:id/outcomes (run outcomes spec
// 5.5): the numbers of the runs created in a window. They hold no secret and
// no tool output, so a peer with the runs token may read them.
export function outcomeRoutes(deps: {
  db: Db
  registry: Pick<Registry, "get">
  now?: () => Date
}): Route[] {
  const now = deps.now ?? (() => new Date())
  return [
    {
      method: "GET",
      path: "/api/outcomes",
      acceptsRunsToken: true,
      handler: async ({ url }) => {
        const at = now()
        const window = parseWindow(url, at)
        const found = await readOutcomes(deps.db, window, at)
        const body: OutcomesResponse = {
          from: window.from.toISOString(),
          to: window.to.toISOString(),
          agents: [...found.values()].toSorted((a, b) =>
            a.agentId.localeCompare(b.agentId),
          ),
        }
        return json(body)
      },
    },
    {
      method: "GET",
      path: "/api/agents/:id/outcomes",
      acceptsRunsToken: true,
      handler: async ({ url, params }) => {
        const agentId = params.id ?? ""
        const at = now()
        // Presets use the service clock, including the full history of one
        // agent. Explicit date ranges keep the 366-day limit.
        const preset = url.searchParams.get("window")
        if (
          preset !== null &&
          (url.searchParams.has("from") ||
            url.searchParams.has("to") ||
            (preset !== "30d" && preset !== "all"))
        ) {
          throw new HttpError(
            400,
            "bad_request",
            "Choose 30d or all without a date range.",
          )
        }
        const window =
          preset === null
            ? parseWindow(url, at)
            : {
                from:
                  preset === "all"
                    ? new Date(0)
                    : new Date(at.getTime() - 30 * DAY_MS),
                to: at,
              }
        // A removed agent keeps its runs, so it keeps its numbers.
        if (
          deps.registry.get(agentId) === undefined &&
          !(await agentHasRuns(deps.db, agentId))
        ) {
          throw new HttpError(
            404,
            "not_found",
            `No agent with id "${agentId}".`,
          )
        }
        const found = await readOutcomes(deps.db, { ...window, agentId }, at)
        const body: AgentOutcomesResponse = {
          from: window.from.toISOString(),
          to: window.to.toISOString(),
          outcomes: found.get(agentId) ?? emptyOutcomes(agentId),
        }
        return json(body)
      },
    },
  ]
}
