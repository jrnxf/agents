// The ACP agents of the owner (more drivers issue 11): the shell reaches the
// runner through the bridge, and a dev build in the browser reads the fake
// source. The browser app has no runner, so it has no agents.
import {
  acpAgentsPath,
  noAcpAgentsPath,
  type AcpAgentsPath,
} from "@jrnxf/agents/chat/client"
import { useQuery, type QueryClient } from "@tanstack/react-query"

import { readsMacRunner, runnerRequest } from "./runner-settings"
import { fakeSource, toBridge } from "./thread-sources"
import { shell } from "@/lib/shell"

import type { Receipt, RunnerCommand } from "@jrnxf/agents/chat/protocol"

export const appAcpAgentsPath: AcpAgentsPath = shell
  ? acpAgentsPath(runnerRequest(toBridge))
  : import.meta.env.DEV
    ? acpAgentsPath(
        runnerRequest(async (request) => (await fakeSource()).fetch(request)),
      )
    : noAcpAgentsPath

const acpAgentsKey = ["runner", "acp-agents"] as const

/** The agents of the runner of this Mac, the oldest first. */
export function useAcpAgents() {
  return useQuery({
    queryKey: acpAgentsKey,
    queryFn: () => appAcpAgentsPath.list(),
    enabled: readsMacRunner,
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
    client.invalidateQueries({ queryKey: ["protocol", "providers"] }),
  ])
  return receipt
}
