// The plan limits of this Mac (more drivers spec 5.8): `GET /v1/limits` of
// the runner, through the protocol source of the page. The shell reads its
// runner, and a dev build in the browser reads the fake source. The browser
// app has no runner, so it reads nothing, and each place stays empty.
import { queryOptions, useQuery, type QueryClient } from "@tanstack/react-query"

import { protocolClient } from "./protocol-source"
import { readsMacRunner } from "./runner-settings"

import type { PlanLimits, ProviderInfo } from "@jrnxf/agents/chat/protocol"

const NO_LIMITS: readonly PlanLimits[] = []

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
})

/**
 * The first read of the limits, for the loader of Usage, so the screen opens
 * with its meters. A failed read does not stop the screen: the section says
 * so. A read the cache holds answers at once.
 */
export async function loadPlanLimits(client: QueryClient): Promise<void> {
  if (!readsMacRunner) return
  await client.ensureQueryData(planLimitsQuery).catch(() => undefined)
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
  const { data, isError } = useQuery({
    ...planLimitsQuery,
    enabled: readsMacRunner,
  })
  if (!readsMacRunner) return { limits: NO_LIMITS, failed: false }
  if (data !== undefined) return { limits: data, failed: false }
  return isError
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
 * True when the runner names Codex as not ready, so Codex gives no limits.
 * The key is the one of the provider list of a new thread, which reads the
 * same path.
 */
export function useCodexNotReady(): boolean {
  const { data } = useQuery({
    queryKey: ["protocol", "providers"],
    queryFn: async (): Promise<ProviderInfo[]> => {
      const client = await protocolClient()
      return client === null ? [] : client.providers()
    },
    enabled: readsMacRunner,
  })
  return (
    data?.some((provider) => provider.id === "codex" && !provider.ready) ??
    false
  )
}
