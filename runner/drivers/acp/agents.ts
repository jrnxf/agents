// The driver of a thread of an ACP agent that the owner added in Settings
// (more drivers spec, section 5.10, issue 11). The store of the runner
// keeps the agents, and `runner/providers/acp.ts` checks them.
import { homedir } from "node:os"

import { UnknownProvider } from "../../thread/host"
import { acpThreadOptions, isAcpData, makeAcpDriver } from "./driver"

import type { AcpAgents } from "../../providers/acp"
import type { Driver, ToolServerAccess } from "../../queue/types"
import type { MakeDriver } from "../../thread/host"

// The id of an agent is the id of its add command, a UUID.
const agentId =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** The driver of a thread of an ACP agent, or null for another provider. */
export function makeAcpAgentDriver(
  input: Parameters<MakeDriver>[0] & {
    records: string
    agents: AcpAgents
    /**
     * Gives a new token of the thread. It runs only for an ACP thread, so
     * the token of a thread of another provider stays.
     */
    threadTools?: () => ToolServerAccess
    /** The stdio bridge of the tools for threads. */
    bridge?: { command: string; args: readonly string[] }
    /**
     * The own folder of a thread with no folder, and the call that makes it
     * (`runner/drivers/claude/thread-home.ts`). Absent: the home folder.
     */
    home?: { path: string; make: () => void }
  },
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
  const { sink, place, data, settings, records, threadTools, bridge, home } =
    input
  // A thread with no folder runs in its own folder, not in the home folder
  // above the data folder (runner issue 24). What the agent can write still
  // rests on its own sandbox.
  const own = place.folder === undefined ? home : undefined
  return makeAcpDriver({
    sink,
    agent,
    cwd: place.folder ?? own?.path ?? homedir(),
    ...(own === undefined ? {} : { beforeStart: own.make }),
    records,
    ...(threadTools === undefined ? {} : { threadTools: threadTools() }),
    ...(bridge === undefined ? {} : { bridge }),
    options: () => acpThreadOptions(settings()),
    onSession: (lists) => agents.saveLists(provider, lists),
    ...(data !== null && isAcpData(data) ? { data } : {}),
  })
}
