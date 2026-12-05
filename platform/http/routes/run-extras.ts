// The two fields of a run that its row does not hold (M4 8): the link of its
// result, and what is left of its workspace. The lists and the detail of the
// runs fill them. The reads cost at most two queries for a page of runs: one for
// the result links, and one for the workspaces. Only a failed run gets a Podman
// measure of its volume.

import pLimit from "p-limit"

import type { Agent } from "../../define"
import { resultJsonSchema } from "../../define/agent"
import type { Registry } from "../../registry"

import { overDiskLimit } from "../../controls/retry"
import type { Db } from "../../db/pool"
import { readResultUrls, type RunRecord } from "../../db/runs"
import { getWorkspaces, type RunWorkspace } from "../../db/workspaces"
import { safeResultUrl } from "../../runs/result-url"
import { MEASURE_LIMIT_MS, SandboxError, type Sandbox } from "../../sandbox"
import type { ApiRun, ApiRunWorkspace } from "../api-types"
import { remember } from "../../remember"
import { toApiRun } from "./runs"

// The volume of an ended run does not change, so its size is read once in
// this time, and not at each load of a list.
const SIZE_MS = 5 * 60_000
// One measure runs Podman commands, and one of them reads each file of a
// volume. A list can hold many failed runs, so only this many run at one time.
const MEASURES_AT_ONCE = 4
// The longest time that a screen waits for the measures. A run with no answer
// by then offers its retry, and the measure goes on for the next load.
const LIST_WAIT_MS = 5_000

const hasUrl = new WeakMap<Agent, boolean>()

/** True when the result of the agent can hold a `url`. */
function resultHasUrl(agent: Agent | undefined): boolean {
  if (agent?.result === undefined) return false
  let known = hasUrl.get(agent)
  if (known === undefined) {
    const { properties } = resultJsonSchema(agent.result)
    known =
      typeof properties === "object" &&
      properties !== null &&
      "url" in properties
    hasUrl.set(agent, known)
  }
  return known
}

export type RunExtrasDeps = {
  registry: Pick<Registry, "getAgent">
  db: Db
  /** With none, the size of a volume is not checked. */
  sandbox?: Sandbox
  /** Default: `LIST_WAIT_MS`. */
  listWaitMs?: number
}

/** Turns run rows into API runs with their result link and workspace. */
export type RunExtras = (runs: readonly RunRecord[]) => Promise<ApiRun[]>

export function createRunExtras(deps: RunExtrasDeps): RunExtras {
  const { registry, db, sandbox } = deps
  // All requests share the limit.
  const inTurn = pLimit(MEASURES_AT_ONCE)
  // `gone` for a volume that Podman does not have.
  const measure = async (runId: string) => {
    if (sandbox === undefined) return null
    try {
      return await sandbox.volumeBytes(runId, {
        timeLimitMs: MEASURE_LIMIT_MS,
      })
    } catch (error) {
      if (error instanceof SandboxError && error.code === "no_sandbox") {
        return "gone" as const
      }
      throw error
    }
  }
  const volumeBytes = remember(
    (runId: string) => inTurn(measure, runId),
    SIZE_MS
  )
  // The measures with no answer yet that a request waited for until its
  // `late`. A later request does not wait for one again, so a hung Podman or a long queue costs one
  // wait, not one for each request.
  const waitedFor = new WeakSet<Promise<unknown>>()

  // Only a failed run has a retry, so only its volume is measured. A Podman
  // error, or no answer before `late`, is no answer: the retry then shows,
  // and the API has the last word.
  async function copyOf(
    run: RunRecord,
    row: RunWorkspace,
    late: Promise<null>
  ): Promise<ApiRunWorkspace["copy"]> {
    if (row.state === "removed") return "gone"
    if (run.state !== "failed") return "ok"
    const read = volumeBytes(run.id)
    if (waitedFor.has(read)) return "ok"
    const answer = await Promise.race([
      read.then(
        (bytes) => ({ bytes }),
        () => ({ bytes: null })
      ),
      late,
    ])
    if (answer === null) {
      // Until its answer comes. Then the next request reads that.
      waitedFor.add(read)
      const settled = () => waitedFor.delete(read)
      read.then(settled, settled)
      return "ok"
    }
    const { bytes } = answer
    if (bytes === "gone") return "gone"
    const diskGb = registry.getAgent(run.agentId)?.workspace?.limits.diskGb
    if (bytes === null || diskGb === undefined) return "ok"
    return overDiskLimit(bytes, diskGb) ? "over_limit" : "ok"
  }

  return async (runs) => {
    const linked = runs
      .filter(
        (run) =>
          run.state === "succeeded" &&
          resultHasUrl(registry.getAgent(run.agentId))
      )
      .map((run) => run.id)
    const [urls, rows] = await Promise.all([
      readResultUrls(db, linked),
      getWorkspaces(
        db,
        runs.map((run) => run.id)
      ),
    ])
    // One wait for the whole list, so the measures that queue do not add up.
    const late = Promise.withResolvers<null>()
    const timer = setTimeout(
      () => late.resolve(null),
      deps.listWaitMs ?? LIST_WAIT_MS
    )
    const filled = Promise.all(
      runs.map(async (run) => {
        const row = rows.get(run.id)
        return {
          ...toApiRun(run),
          resultUrl: safeResultUrl(urls.get(run.id)),
          workspace:
            row === undefined
              ? null
              : {
                  state: row.state,
                  keepUntil: row.keepUntil?.toISOString() ?? null,
                  copy: await copyOf(run, row, late.promise),
                },
        }
      })
    )
    return filled.finally(() => clearTimeout(timer))
  }
}
