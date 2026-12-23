// The ACP agents of the owner (more drivers issue 11): the shell reaches the
// runner through the bridge, and a dev build in the browser reads the fake
// source. The browser app has no runner, so it has no agents.
import {
  acpAgentsPath,
  noAcpAgentsPath,
  type AcpAgentsPath,
} from "@jrnxf/agents/chat/client"
import { queryOptions, useQuery, type QueryClient } from "@tanstack/react-query"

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

/** The agents of the runner of this Mac, the oldest first. */
export const acpAgentsQuery = queryOptions({
  queryKey: acpAgentsKey,
  queryFn: () => appAcpAgentsPath.list(),
  refetchInterval: (query) => whileChecking(query.state.data),
  // A first read that failed, with its retries, shows the error row with
  // "Try again". A new read on mount would hide it again for its retries.
  retryOnMount: false,
})

/**
 * How long the loader of Settings waits for the agents. It is under the
 * pending time of the router (150ms), so the pending screen never shows: a
 * quick answer opens Settings with its rows in one paint, and a slow one does
 * not keep the window blank on a cold start.
 */
const LOAD_WAIT_MS = 100

/**
 * The first read of the agents, for the loader of Settings. The list of the
 * new thread screen holds the agents too, so a move from there reads
 * nothing. A failed read does not stop the screen: the group shows the
 * error.
 */
export async function loadAcpAgents(client: QueryClient): Promise<void> {
  if (!readsMacRunner) return
  const providers = client.getQueryState<ProviderInfo[]>(providersKey)
  if (
    client.getQueryData(acpAgentsKey) === undefined &&
    providers?.data !== undefined
  ) {
    client.setQueryData(
      acpAgentsKey,
      providers.data.filter((provider) => provider.kind === "acp"),
      { updatedAt: providers.dataUpdatedAt },
    )
  }
  const read = client.ensureQueryData(acpAgentsQuery).catch(() => undefined)
  await Promise.race([
    read,
    new Promise((resolve) => setTimeout(resolve, LOAD_WAIT_MS)),
  ])
}

/** The agents of the runner of this Mac, the oldest first. */
export function useAcpAgents() {
  return useQuery({ ...acpAgentsQuery, enabled: readsMacRunner })
}

/**
 * True once the list of agents answered, with the agents or an error, or
 * when the app has no runner. Until then Settings holds back the groups from
 * Providers down: the number of rows is not known, and rows that came later
 * would push the groups under them down.
 */
export function useAcpAgentsAnswered(): boolean {
  const { data, error } = useAcpAgents()
  return !readsMacRunner || data !== undefined || error !== null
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
