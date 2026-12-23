// The plan limits of this Mac (more drivers spec 5.8): `GET /v1/limits` of
// the runner, through the protocol source of the page. The shell reads its
// runner, and a dev build in the browser reads the fake source. The browser
// app has no runner, so it reads nothing, and each place stays empty.
import { queryOptions, useQuery, type QueryClient } from "@tanstack/react-query"

import { protocolClient, protocolProvidersQuery } from "./protocol-source"
import { readsMacRunner } from "./runner-settings"

import type { PlanLimits, ProviderInfo } from "@jrnxf/agents/chat/protocol"

const NO_LIMITS: readonly PlanLimits[] = []
const NO_PROVIDERS: readonly ProviderInfo[] = []

export const planLimitsQuery = queryOptions({
  queryKey: ["protocol", "limits"],
  queryFn: async (): Promise<readonly PlanLimits[]> => {
    const client = await protocolClient()
    return client === null ? NO_LIMITS : client.limits()
  },
  // The runner keeps the windows in memory, so a read is cheap. Each Codex
  // process and each Claude turn moves them, so read again as the host
  // usage does.
  refetchInterval: 30_000,
  // The runner is on this Mac, so a failed read does not pass with a second
  // try a second later. The app default (two retries, 1s and 2s apart) held
  // the error line back about 3s more. The read of the interval is the retry.
  retry: false,
})

/**
 * Starts the read of the limits and of the provider list, for the loader of
 * Usage. The loader does not wait: on a cold start the window would stay
 * blank until the runner answers (950ms for an 800ms answer, against 240ms).
 * A move to Usage in the app finds the limits in the cache, since the
 * Workspace row reads them, so the meters show with no skeleton. Else the
 * skeleton has two cards for each ready provider, from the provider list.
 */
export function startPlanLimits(client: QueryClient): void {
  if (!readsMacRunner) return
  void client.prefetchQuery(protocolProvidersQuery)
  void client.prefetchQuery(planLimitsQuery)
}

export type PlanLimitsRead = {
  /** Undefined while the first read runs. */
  limits: readonly PlanLimits[] | undefined
  /** The first read failed, so the app has no limits to show. */
  failed: boolean
}

/**
 * The plan limits of this Mac, and whether the first read failed. A later
 * failed read keeps the limits of the last read that answered, as the query
 * does. With no runner, or a runner with no such path, the list is empty.
 */
export function usePlanLimitsRead(): PlanLimitsRead {
  const { data, isError, errorUpdatedAt } = useQuery({
    ...planLimitsQuery,
    enabled: readsMacRunner,
  })
  if (!readsMacRunner) return { limits: NO_LIMITS, failed: false }
  if (data !== undefined) return { limits: data, failed: false }
  // A new read of a query with no data sets its status back to pending, so
  // `isError` is false while the interval or the loader reads again. The
  // time of the last error stays, so the error line does not turn into the
  // skeleton every 30s.
  return isError || errorUpdatedAt > 0
    ? { limits: NO_LIMITS, failed: true }
    : { limits: undefined, failed: false }
}

/**
 * The plan limits of this Mac. Undefined while the first read runs, and
 * empty with no runner, a runner with no such path, or a first read that
 * failed.
 */
export function usePlanLimits(): readonly PlanLimits[] | undefined {
  return usePlanLimitsRead().limits
}

/**
 * The providers of this Mac: which are ready, and why not. Undefined before
 * the first read. Empty with no runner.
 */
export function useMacProviders(): readonly ProviderInfo[] | undefined {
  const { data } = useQuery({
    ...protocolProvidersQuery,
    enabled: readsMacRunner,
  })
  return readsMacRunner ? data : NO_PROVIDERS
}
