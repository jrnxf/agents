// The ACP agents of the owner (more drivers issue 11, spec 5.10). The owner
// adds an agent by its command in Settings, with `acp_agent.add`, and takes
// it off with `acp_agent.remove`. The runner keeps the list in its store.
//
// At the start of the runner and at each add, the runner checks each agent:
// it starts the command, sends `initialize`, and ends the process. A failed
// check gives a provider that is not ready, with the error as its reason.
// The runner never downloads an agent: it runs only what the owner typed.
//
// The environment of an agent may hold a key. It never goes into a log
// line, an event, an error text or `GET /v1/providers`: only its names do.
import * as acp from "@agentclientprotocol/sdk"
import {
  REFUSAL,
  canonical,
  type ProviderInfo,
  type Receipt,
  type RunnerCommand,
} from "@jrnxf/agents/chat/protocol"
import { spawn } from "node:child_process"
import { homedir } from "node:os"
import { Readable, Writable } from "node:stream"

import { scrubSecrets, type AcpAgent } from "../drivers/acp/driver"
import { killGroup } from "../drivers/claude/process"

import type {
  AcpAgentRow,
  AcpAgentRows,
  AgentChoice,
  RunnerReceipt,
} from "../store/acp-agents"

/**
 * The longest time that a check waits for `initialize`. OpenCode answered in
 * about 4.6s on a Mac in December 2026, so 15s leaves room for an agent
 * that `npx` starts on its first run.
 */
export const CHECK_TIMEOUT_MS = 15_000

/** The end of the stderr of the agent that a failed check shows. */
const stderrKeep = 2048

/** How long a failed `initialize` waits for the exit of the agent. */
const exitWaitMs = 1000

/** The result of a check of one agent. */
export type AcpCheck = { ready: true } | { ready: false; reason: string }

export type CheckAcpAgent = (agent: AcpAgent) => Promise<AcpCheck>

function messageOf(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Starts the command of an agent, sends `initialize` with ACP version 1, and
 * ends the process. The reason of a failure names what to do, and holds no
 * value of the environment of the agent.
 */
export async function checkAcpAgent(
  agent: AcpAgent,
  timeoutMs = CHECK_TIMEOUT_MS,
): Promise<AcpCheck> {
  const scrub = (text: string) => scrubSecrets(text, process.env, agent.env)
  const terminal = `Run \`${agent.command}\` in a terminal to see why.`
  const child = spawn(agent.command, [...(agent.args ?? [])], {
    cwd: homedir(),
    env: { ...process.env, ...agent.env },
    detached: true,
    stdio: ["pipe", "pipe", "pipe"],
  })
  let stderr = ""
  child.stderr?.on("data", (data: Buffer) => {
    stderr = (stderr + data.toString("utf8")).slice(-stderrKeep)
  })
  // The tail of the stderr, with no part line at its start.
  const tail = () => {
    const text =
      stderr.length < stderrKeep
        ? stderr
        : stderr.slice(stderr.indexOf("\n") + 1)
    return scrub(text.trim())
  }
  const closed = new Promise<void>((resolve) => {
    child.once("close", () => resolve())
    child.once("error", () => resolve())
  })
  const failed = new Promise<AcpCheck>((resolve) => {
    child.once("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") {
        resolve({
          ready: false,
          reason: `The command \`${agent.command}\` was not found. Install ${agent.name}, or give the full path of its command.`,
        })
      } else if (error.code === "EACCES") {
        resolve({
          ready: false,
          reason: `The runner cannot run \`${agent.command}\`. Make it executable.`,
        })
      } else {
        resolve({
          ready: false,
          reason: scrub(`${agent.name} did not start: ${error.message}`),
        })
      }
    })
    // A wait for the stderr: an exit can come before its last bytes.
    child.once("exit", () => {
      void closed.then(() => {
        const text = tail()
        resolve({
          ready: false,
          reason:
            text === ""
              ? `${agent.name} exited before it answered. ${terminal}`
              : `${agent.name} exited before it answered:\n${text}`,
        })
      })
    })
  })
  let timer: ReturnType<typeof setTimeout> | undefined
  let exitTimer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<AcpCheck>((resolve) => {
    timer = setTimeout(
      () =>
        resolve({
          ready: false,
          reason: `${agent.name} did not answer in ${timeoutMs / 1000}s. ${terminal}`,
        }),
      timeoutMs,
    )
  })
  const { stdin, stdout } = child
  let connection: acp.ClientConnection | null = null
  try {
    if (stdin === null || stdout === null) {
      return { ready: false, reason: `${agent.name} did not start.` }
    }
    // A command that is not there fails the write of `initialize` before
    // its own error comes, so the check waits for the start first.
    const spawned = new Promise<null>((resolve) => {
      child.once("spawn", () => resolve(null))
    })
    const start = await Promise.race([spawned, failed, late])
    if (start !== null) return start
    // A write after the exit fails here, not in the stream.
    stdin.on("error", () => undefined)
    const opened = acp
      .client()
      .connect(
        acp.ndJsonStream(
          Writable.toWeb(stdin) as WritableStream<Uint8Array>,
          Readable.toWeb(stdout) as ReadableStream<Uint8Array>,
        ),
      )
    connection = opened
    const answered = opened.agent
      .request("initialize", {
        protocolVersion: 1,
        clientCapabilities: {},
        clientInfo: { name: "agents", version: "1" },
      })
      .then(
        (init): AcpCheck =>
          init.protocolVersion === 1
            ? { ready: true }
            : {
                ready: false,
                reason: `${agent.name} speaks ACP version ${init.protocolVersion}, and the runner speaks only version 1.`,
              },
        // The connection closes before the exit of a crashed agent comes,
        // and its stderr says more than "connection closed".
        (error: unknown): Promise<AcpCheck> =>
          Promise.race([
            failed,
            new Promise<AcpCheck>((resolve) => {
              exitTimer = setTimeout(
                () =>
                  resolve({
                    ready: false,
                    reason: scrub(
                      `${agent.name} failed initialize: ${messageOf(error)}`,
                    ),
                  }),
                exitWaitMs,
              )
            }),
          ]),
      )
    return await Promise.race([answered, failed, late])
  } finally {
    clearTimeout(timer)
    clearTimeout(exitTimer)
    connection?.close()
    stdin?.end()
    if (child.pid !== undefined && child.pid > 1) killGroup(child.pid)
  }
}

/** The registry of the ACP agents of a runner. */
export type AcpAgents = {
  /** Starts the check of each agent: at the start of the runner. */
  checkAll(): void
  /**
   * The provider of each agent, the oldest first. It waits for the checks
   * that run, so a read just after the start gives their answers.
   */
  providers(): Promise<ProviderInfo[]>
  /** The command of an agent, or null when no agent has the id. */
  agent(id: string): AcpAgent | null
  /**
   * Does one runner command, with the rule of one effect (protocol rule 6).
   * An add answers after the check of the new agent.
   */
  command(command: RunnerCommand): Promise<Receipt>
  /** Keeps the lists of the last session of an agent (spec 5.7). */
  saveLists(
    id: string,
    lists: { modes: AgentChoice[]; models: AgentChoice[] },
  ): void
}

export type AcpAgentsOptions = {
  rows: AcpAgentRows
  check?: CheckAcpAgent
  now?: () => number
  log?: (line: string) => void
}

function agentOf(row: AcpAgentRow): AcpAgent {
  return { name: row.name, command: row.command, args: row.args, env: row.env }
}

function digestOf(command: RunnerCommand): string {
  return new Bun.CryptoHasher("sha256").update(canonical(command)).digest("hex")
}

const defaultChoice = { value: "", label: "Default" }

/** The lists of a session, with "Default" first (spec 5.7). */
function withDefault(list: AgentChoice[] | null): AgentChoice[] {
  return [defaultChoice, ...(list ?? []).filter((one) => one.value !== "")]
}

function refused(
  command: RunnerCommand,
  code: string,
  message: string,
): Receipt {
  return { command: command.id, state: "refused", reason: { code, message } }
}

export function makeAcpAgents(options: AcpAgentsOptions): AcpAgents {
  const { rows } = options
  const check = options.check ?? ((agent) => checkAcpAgent(agent))
  const now = options.now ?? Date.now
  const log = options.log ?? ((line: string) => console.log(line))
  /** The last check of each agent, or the one that runs. */
  const checks = new Map<string, Promise<AcpCheck>>()

  function start(row: AcpAgentRow): Promise<AcpCheck> {
    const started = check(agentOf(row)).catch((error: unknown): AcpCheck => ({
      ready: false,
      reason: scrubSecrets(messageOf(error), process.env, row.env),
    }))
    checks.set(row.id, started)
    void started.then((result) => {
      // Only the name: the reason can hold the stderr of the agent.
      log(
        `runner: the ACP agent ${row.name} is ${result.ready ? "ready" : "not ready"}`,
      )
    })
    return started
  }

  function providerOf(row: AcpAgentRow, result: AcpCheck): ProviderInfo {
    return {
      id: row.id,
      label: row.name,
      kind: "acp",
      ready: result.ready,
      ...(result.ready ? {} : { reason: result.reason }),
      models: withDefault(row.models).map((one) => ({ ...one, efforts: [] })),
      defaultModel: "",
      modes: withDefault(row.modes),
      defaultMode: "",
      agent: {
        command: row.command,
        args: row.args,
        env: Object.keys(row.env),
      },
    }
  }

  return {
    checkAll() {
      for (const row of rows.list()) void start(row)
    },

    async providers() {
      const list = rows.list()
      const results = await Promise.all(
        list.map((row) => checks.get(row.id) ?? start(row)),
      )
      return list.map((row, i) =>
        providerOf(row, results[i] ?? { ready: false, reason: "" }),
      )
    },

    agent(id) {
      const row = rows.get(id)
      return row === null ? null : agentOf(row)
    },

    async command(command) {
      // All of this runs at once, with no await before the write, so a
      // retry that comes while the check of the first one runs finds the
      // receipt.
      const digest = digestOf(command)
      const kept = rows.receipt(command.id)
      if (kept !== null) {
        return kept.digest === digest
          ? kept.receipt
          : refused(
              command,
              REFUSAL.idReused,
              "This command id was sent before with another body.",
            )
      }
      const accepted: Receipt = { command: command.id, state: "accepted" }
      const receipt = (r: Receipt): RunnerReceipt => ({ digest, receipt: r })
      if (command.type === "acp_agent.remove") {
        if (!rows.remove(command.agent, receipt(accepted))) {
          const unknown = refused(
            command,
            REFUSAL.agentUnknown,
            "This runner has no such agent.",
          )
          rows.keepReceipt(receipt(unknown))
          return unknown
        }
        checks.delete(command.agent)
        return accepted
      }
      const row: AcpAgentRow = {
        id: command.id,
        name: command.name,
        command: command.command,
        args: command.args ?? [],
        env: command.env ?? {},
        addedAt: now(),
        modes: null,
        models: null,
      }
      rows.add(row, receipt(accepted))
      await start(row)
      return accepted
    },

    saveLists(id, lists) {
      rows.saveLists(id, lists)
    },
  }
}
