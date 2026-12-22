// The plan limits of this Mac (more drivers spec 5.8): `GET /v1/limits` of
// the runner, through the protocol source of the page. The shell reads its
// runner, and a dev build in the browser reads the fake source. The browser
// app has no runner, so it reads nothing, and each place stays empty.
import { queryOptions, useQuery } from "@tanstack/react-query"

import { protocolClient } from "./protocol-source"
import { readsMacRunner } from "./runner-settings"

import type { PlanLimits } from "@jrnxf/agents/chat/protocol"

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
 * The plan limits of this Mac. Undefined while the first read runs, and
 * empty with no runner, a runner with no such path, or a failed read.
 */
export function usePlanLimits(): readonly PlanLimits[] | undefined {
  const { data, isError } = useQuery({
    ...planLimitsQuery,
    enabled: readsMacRunner,
  })
  if (!readsMacRunner || isError) return NO_LIMITS
  return data
}
