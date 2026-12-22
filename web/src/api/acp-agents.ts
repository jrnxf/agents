// The ACP agents of the owner (more drivers issue 11): the shell reaches the
// runner through the bridge, and a dev build in the browser reads the fake
// source. The browser app has no runner, so it has no agents.
import {
  acpAgentsPath,
  noAcpAgentsPath,
  type AcpAgentsPath,
} from "@jrnxf/agents/chat/client"
import {
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query"

import { readsMacRunner, runnerRequest } from "./runner-settings"
import { fakeSource, toBridge } from "./thread-sources"
import { shell } from "@/lib/shell"

import type {
  ProviderInfo,
  Receipt,
  RunnerCommand,
} from "@jrnxf/agents/chat/protocol"

export const appAcpAgentsPath: AcpAgentsPath = shell
  ? acpAgentsPath(runnerRequest(toBridge))
  : import.meta.env.DEV
    ? acpAgentsPath(
        runnerRequest(async (request) => (await fakeSource()).fetch(request)),
      )
    : noAcpAgentsPath

const acpAgentsKey = ["runner", "acp-agents"] as const

/** The list of the new thread screen, which holds the agents too. */
const providersKey = ["protocol", "providers"] as const

/** How often a list reads again while the runner checks an agent. */
const CHECK_POLL_MS = 1000

/**
 * The refetch interval of a list of providers: short while the runner
 * checks an agent, as no request waits for a check (`runner/providers/acp.ts`).
 */
export function whileChecking(
  providers: readonly ProviderInfo[] | undefined,
): number | false {
  return providers?.some((provider) => provider.checking === true)
    ? CHECK_POLL_MS
    : false
}

/**
 * The agents of the runner of this Mac, the oldest first. The first data
 * comes from the list of the new thread screen when it has one, so the rows
 * show with no skeleton.
 */
export function useAcpAgents() {
  const client = useQueryClient()
  return useQuery({
    queryKey: acpAgentsKey,
    queryFn: () => appAcpAgentsPath.list(),
    enabled: readsMacRunner,
    initialData: () =>
      client
        .getQueryData<ProviderInfo[]>(providersKey)
        ?.filter((provider) => provider.kind === "acp"),
    initialDataUpdatedAt: () =>
      client.getQueryState(providersKey)?.dataUpdatedAt,
    refetchInterval: (query) => whileChecking(query.state.data),
  })
}

/**
 * Sends one runner command, then reads the agents and the providers of the
 * new thread screen again.
 */
export async function sendAcpCommand(
  client: QueryClient,
  command: RunnerCommand,
): Promise<Receipt> {
  const receipt = await appAcpAgentsPath.send(command)
  await Promise.all([
    client.invalidateQueries({ queryKey: acpAgentsKey }),
    client.invalidateQueries({ queryKey: providersKey }),
  ])
  return receipt
}
