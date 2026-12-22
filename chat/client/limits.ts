// The plan limits of the runner (more drivers spec 5.8): the latest windows
// of each provider, from `GET /v1/limits`. A runner that predates the path
// answers 404, and gives no limits, so each place that shows them stays
// empty.
import { limitsAnswerSchema, type PlanLimits } from "../protocol/limits"

/** The plan limits of a source. Empty when the source has no such path. */
export async function readLimits(
  get: (path: string) => Promise<Response>,
): Promise<PlanLimits[]> {
  const response = await get("/v1/limits")
  if (response.status === 404) return []
  if (!response.ok) throw new Error(`The source answered ${response.status}.`)
  return limitsAnswerSchema.parse(await response.json()).limits
}
