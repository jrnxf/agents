// The ACP agents that the runner can run, until the owner adds them in
// Settings (more drivers spec, section 5.10, issue 11). Until then a hand
// run names them with one environment variable:
//
// - AGENTS_RUNNER_ACP_AGENTS: a JSON file `{ "<provider id>": { "name":
//   "Gemini CLI", "command": "gemini", "args": ["--acp"], "env": {} } }`.
//   A thread whose provider is one of the ids runs that agent.
import { readFileSync } from "node:fs"
import { homedir } from "node:os"
import { z } from "zod"

import {
  acpThreadOptions,
  isAcpData,
  makeAcpDriver,
  type AcpAgent,
} from "./driver"

import type { Driver, ToolServerAccess } from "../../queue/types"
import type { MakeDriver } from "../../thread/host"

const agentsSchema = z.record(
  z.string().min(1),
  z.object({
    name: z.string().min(1),
    command: z.string().min(1),
    args: z.array(z.string()).optional(),
    env: z.record(z.string(), z.string()).optional(),
  }),
)

// The ids of the providers that have their own driver.
const builtIn = new Set(["claude", "codex", "fake"])

/** The agent of a provider id, or null when no ACP agent has that id. */
export function acpAgent(provider: string): AcpAgent | null {
  const file = process.env.AGENTS_RUNNER_ACP_AGENTS
  if (!file || builtIn.has(provider)) return null
  let agents: z.infer<typeof agentsSchema>
  try {
    agents = agentsSchema.parse(JSON.parse(readFileSync(file, "utf8")))
  } catch (error) {
    throw new Error("AGENTS_RUNNER_ACP_AGENTS names no agent list.", {
      cause: error,
    })
  }
  return agents[provider] ?? null
}

/** The driver of a thread of an ACP agent, or null for another provider. */
export function makeAcpAgentDriver(
  input: Parameters<MakeDriver>[0] & {
    records: string
    /**
     * Gives a new token of the thread. It runs only for an ACP thread, so
     * the token of a thread of another provider stays.
     */
    threadTools?: () => ToolServerAccess
    /** The stdio bridge of the tools for threads. */
    bridge?: { command: string; args: readonly string[] }
  },
): Driver | null {
  const agent = acpAgent(input.provider)
  if (agent === null) return null
  const { sink, place, data, settings, records, threadTools, bridge } = input
  return makeAcpDriver({
    sink,
    agent,
    cwd: place.folder ?? homedir(),
    records,
    ...(threadTools === undefined ? {} : { threadTools: threadTools() }),
    ...(bridge === undefined ? {} : { bridge }),
    options: () => acpThreadOptions(settings()),
    ...(data !== null && isAcpData(data) ? { data } : {}),
  })
}
