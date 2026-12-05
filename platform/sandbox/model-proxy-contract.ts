// The part of the model proxy (M4 6.11, platform/model-proxy on the branch
// of pull request 64) that the workspace of a run uses. The names and the
// shapes are those of that module, so its proxy fits here as it is. When
// both are on main, this file goes, and the imports name that module.
//
// The proxy lives in the service and adds the credential of the host. The
// sandbox side only mounts its socket folder and passes its env pairs: it
// reads no credential and adds none.
//
// Order: the workspace opens the proxy before the container starts or
// `claude` attaches, and closes it when the container stops (a wait, a
// cancel, the end of the run).

import type { Agent, Pool } from "../define"
import { MODEL_PORT } from "./types"

export type ModelProxyRun = {
  /** The pool of the agent. It picks the credential. */
  pool: Pool
  /** The model of the agent and the models of `workspace.models`. */
  models: readonly string[]
  /** The spend cap of the run, in USD at API prices (`limits.maxUsd`). */
  maxUsd: number
}

export type OpenModelProxy = {
  /**
   * The host folder that holds the socket `MODEL_SOCKET` of the run. The
   * container mounts it at its create, so the folder of a run must not
   * change between two opens.
   */
  socketDir: string
  /** The env pairs that `claude` in the sandbox needs. No secret. */
  env: Record<string, string>
}

export interface ModelProxy {
  /** Opens the socket of a run. An open socket of the run closes first. */
  open(runId: string, run: ModelProxyRun): Promise<OpenModelProxy>
  /** The spend of a run from the records of the proxy. */
  spend(runId: string): Promise<{ usd: number }>
  /** Closes the socket of a run. A run with no socket is a no-op. */
  close(runId: string): Promise<void>
}

// The default cap of pull request 64 (`defaultMaxUsd`), for an agent that
// has no `limits.maxUsd` before that change is on main.
const defaultMaxUsd = 5

/**
 * What the proxy of a run of `agent` allows, as `modelProxyRun` of the
 * proxy module gives it. Undefined for an agent with no workspace.
 */
export function modelProxyRun(agent: Agent): ModelProxyRun | undefined {
  const { workspace } = agent
  if (workspace === undefined) return undefined
  // Both fields come with pull request 64. Until then they can be missing.
  const cap: unknown = Reflect.get(agent.limits, "maxUsd")
  const more: unknown = Reflect.get(workspace, "models")
  return {
    pool: agent.pool,
    models: [
      agent.model,
      ...(Array.isArray(more)
        ? more.filter((model) => typeof model === "string")
        : []),
    ],
    maxUsd: typeof cap === "number" ? cap : defaultMaxUsd,
  }
}

/** The env of a proxy that follows the contract, for the fake and tests. */
export function proxyEnv(): Record<string, string> {
  return {
    ANTHROPIC_BASE_URL: `http://127.0.0.1:${MODEL_PORT}`,
    // A fixed word, so that `claude` starts. The proxy removes it.
    ANTHROPIC_API_KEY: "proxy-managed",
  }
}

export type FakeModelProxy = ModelProxy & {
  /** The runs that are open now. */
  openRuns(): string[]
  /** Each call, in order, as `open <runId>` or `close <runId>`. */
  calls: string[]
  /** The last options of each run. */
  runs: Map<string, ModelProxyRun>
}

/** A proxy with no socket, for the tests below the container level. */
export function createFakeModelProxy(): FakeModelProxy {
  const open = new Set<string>()
  const calls: string[] = []
  const runs = new Map<string, ModelProxyRun>()
  return {
    calls,
    runs,
    async open(runId, run) {
      calls.push(`open ${runId}`)
      open.add(runId)
      runs.set(runId, run)
      return { socketDir: `/fake/model/${runId}`, env: proxyEnv() }
    },
    async spend() {
      return { usd: 0 }
    },
    async close(runId) {
      calls.push(`close ${runId}`)
      open.delete(runId)
    },
    openRuns: () => [...open],
  }
}
