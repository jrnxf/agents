// A model proxy with no socket and no model API, for the tests of the
// executor below the container level. It keeps the calls in order, so a
// test can check that the proxy opens before `claude` attaches and closes
// when the container stops.

import {
  MODEL_PLACEHOLDER,
  MODEL_RELAY_PORT,
  type ModelProxy,
  type ModelProxyRun,
} from "./proxy"

export type FakeModelProxy = ModelProxy & {
  /** The runs that are open now. */
  openRuns(): string[]
  /** Each call, in order, as `open <runId>`, `spend <runId>` or `close <runId>`. */
  calls: string[]
  /** The last options of each run. */
  runs: Map<string, ModelProxyRun>
  /** The spend that spend() gives for a run. Default: nothing. */
  spends: Map<string, Awaited<ReturnType<ModelProxy["spend"]>>>
  /** What liveUsd() gives for a run. Default: 0. */
  live: Map<string, number>
}

export function createFakeModelProxy(): FakeModelProxy {
  const open = new Set<string>()
  const calls: string[] = []
  const runs = new Map<string, ModelProxyRun>()
  const spends: FakeModelProxy["spends"] = new Map()
  const live = new Map<string, number>()
  return {
    calls,
    runs,
    spends,
    live,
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
    async spend(runId) {
      calls.push(`spend ${runId}`)
      return spends.get(runId) ?? { usd: 0, requests: 0, capReached: false }
    },
    liveUsd: (runId) => live.get(runId) ?? 0,
    async close(runId) {
      calls.push(`close ${runId}`)
      open.delete(runId)
    },
    openRuns: () => [...open],
  }
}
