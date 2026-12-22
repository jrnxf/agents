// The driver of a thread of an ACP agent that the owner added in Settings
// (more drivers spec, section 5.10, issue 11). The store of the runner
// keeps the agents, and `runner/providers/acp.ts` checks them.
import { homedir } from "node:os"

import { UnknownProvider } from "../../thread/host"
import { acpThreadOptions, isAcpData, makeAcpDriver } from "./driver"

import type { AcpAgents } from "../../providers/acp"
import type { Driver } from "../../queue/types"
import type { MakeDriver } from "../../thread/host"

// The id of an agent is the id of its add command, a UUID.
const agentId =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** The driver of a thread of an ACP agent, or null for another provider. */
export function makeAcpAgentDriver(
  input: Parameters<MakeDriver>[0] & { records: string; agents: AcpAgents },
): Driver | null {
  const { provider, agents } = input
  const agent = agents.agent(provider)
  if (agent === null) {
    if (!agentId.test(provider)) return null
    // Its threads keep their logs, and a new turn cannot start.
    throw new UnknownProvider(
      provider,
      "The agent of this thread was removed in Settings.",
    )
  }
  const { sink, place, data, settings, records } = input
  return makeAcpDriver({
    sink,
    agent,
    cwd: place.folder ?? homedir(),
    records,
    options: () => acpThreadOptions(settings()),
    onSession: (lists) => agents.saveLists(provider, lists),
    ...(data !== null && isAcpData(data) ? { data } : {}),
  })
}
