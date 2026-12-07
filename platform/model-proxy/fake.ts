// A model proxy with no socket and no model API, for the tests of the
// executor below the container level. It keeps the calls in order, so a
// test can check that the proxy opens before `claude` attaches and closes
// when the container stops.

import {
  MODEL_PLACEHOLDER,
  MODEL_RELAY_PORT,
  type ModelProxy,
  type ModelProxyEnd,
  type ModelProxyRun,
} from "./proxy"

export type FakeModelProxy = ModelProxy & {
  /** The runs that are open now. */
  openRuns(): string[]
  /** Each call, in order, as `open <runId>` or `close <runId>`. */
  calls: string[]
  /** The last options of each run. */
  runs: Map<string, ModelProxyRun>
  /** What close() gives for a run. Default: no cap refusal. */
  ends: Map<string, ModelProxyEnd>
  /** The pending spend of each agent. Default: 0. */
  pendingUsd: Map<string, number>
}

export function createFakeModelProxy(): FakeModelProxy {
  const open = new Set<string>()
  const calls: string[] = []
  const runs = new Map<string, ModelProxyRun>()
  const ends: FakeModelProxy["ends"] = new Map()
  const pendingUsd = new Map<string, number>()
  return {
    calls,
    runs,
    ends,
    pendingUsd,
    async open(runId, run) {
      calls.push(`open ${runId}`)
      open.add(runId)
      runs.set(runId, run)
      return {
        socketDir: `/fake/model/${runId}`,
        env: {
          ANTHROPIC_BASE_URL: `http://127.0.0.1:${MODEL_RELAY_PORT}`,
          ANTHROPIC_API_KEY: MODEL_PLACEHOLDER,
        },
      }
    },
    pending: {
      agent: (agentId) => pendingUsd.get(agentId) ?? 0,
      pool: (pool) => {
        const agents = new Set(
          [...runs.values()]
            .filter((run) => run.pool === pool)
            .map((run) => run.agentId),
        )
        let sum = 0
        for (const agentId of agents) sum += pendingUsd.get(agentId) ?? 0
        return sum
      },
    },
    async close(runId) {
      calls.push(`close ${runId}`)
      const wasOpen = open.delete(runId)
      return wasOpen
        ? (ends.get(runId) ?? { capRefused: false, spendUsd: null })
        : { capRefused: false, spendUsd: null }
    },
    async flush() {},
    openRuns: () => [...open],
  }
}
