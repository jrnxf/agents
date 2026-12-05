// Spike only, not for main. A sandbox run of the real executor, Podman and
// model proxy, with the proxy upstream on a fake Messages API
// (spikes/interactive-session/fake-api.ts). It answers two questions:
// - Does an image block of a user message and Options.effort reach the
//   model API through the proxy, from `claude` in the sandbox?
// - Does a run on a copy of the volume of a SUCCEEDED run resume its
//   session with its history (the retry path: copyFrom and forkSession)?
//
// Run: CLAUDE_CODE_OAUTH_TOKEN=spike-fake-token SPIKE_OUT=<dir> \
//   bun test ./tests/live/spike-interactive.live.ts
// The token is a fake: the fake API takes anything.

import { afterAll, beforeAll, expect, test } from "bun:test"
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { query, type SDKUserMessage } from "@anthropic-ai/claude-agent-sdk"

import { migrate } from "@/platform/db/migrate"
import { createDb, type Db } from "@/platform/db/pool"
import { getRun, readEventsAfter, type RunRecord } from "@/platform/db/runs"
import { getWorkspace } from "@/platform/db/workspaces"
import { defineAgent, manual } from "@/platform/define"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"
import { until } from "@/tests/support/service-process"
import { testInstance } from "@/tests/support/sandbox"
import { startFakeApi } from "@/spikes/interactive-session/fake-api"
import {
  makeBareRepository,
  MODEL,
  probePodman,
  REPOSITORY,
  startHarness,
  type Harness,
} from "./sandbox-harness"

const out = process.env.SPIKE_OUT ?? mkdtempSync(join(tmpdir(), "spike-"))
const api = startFakeApi(join(out, "api"), 18555)
process.env.SPIKE_MODEL_UPSTREAM = api.url

const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="

const agent = defineAgent({
  id: "spike-followup",
  description: "Spike",
  model: MODEL,
  pool: "plan",
  budget: { usdPerWeek: 5, atBudget: "ask" },
  triggers: [manual()],
  tools: [],
  workspace: { repository: REPOSITORY, limits: { commandSec: 120 } },
  title: () => "Spike",
  limits: { maxTurns: 4, maxMinutes: 5, maxUsd: 0.5 },
  prompt: () => "FIRSTPROMPT-KESTREL: say hello.",
})

// Puts an image block in the first user message and sets effort, as the
// runner of the build would.
async function* withImage(
  prompt: AsyncIterable<SDKUserMessage>
): AsyncGenerator<SDKUserMessage> {
  let first = true
  for await (const message of prompt) {
    if (first && Array.isArray(message.message.content)) {
      first = false
      yield {
        ...message,
        message: {
          ...message.message,
          content: [
            {
              type: "image",
              source: { type: "base64", media_type: "image/png", data: PNG },
            },
            ...message.message.content,
          ],
        },
      }
    } else yield message
  }
}
let inject = true
const spikeQuery: typeof query = (params) =>
  query({
    ...params,
    prompt:
      inject && typeof params.prompt !== "string"
        ? withImage(params.prompt)
        : params.prompt,
    options: { ...params.options, ...(inject ? { effort: "high" } : {}) },
  })

let postgres: TestPostgres
let db: Db
let dataDir: string
let harness: Harness

beforeAll(async () => {
  postgres = await startPostgres()
  const url = await postgres.createDatabase()
  await migrate(url)
  db = createDb(url)
  dataDir = realpathSync(mkdtempSync(join(tmpdir(), "spike-sandbox-")))
  const bare = makeBareRepository(dataDir, { "README.md": "# Spike\n" })
  harness = startHarness({
    db,
    agents: [agent],
    dataDir,
    bare,
    instance: testInstance(),
    query: spikeQuery,
  })
  // The planned change: a succeeded run keeps its volume. The end of the
  // workspace calls sandbox.remove for a succeeded run, so the spike keeps
  // the volume and removes only the container.
  const keep = harness.sandbox.removeContainer
  harness.sandbox.remove = async (runId) => {
    harness.order.push(`remove kept the volume of ${runId}`)
    await keep(runId)
  }
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await harness?.executor.close()
  for (const entry of (await harness?.sandbox.list()) ?? []) {
    await harness.sandbox.removeContainer(entry.runId).catch(() => {})
  }
  for (const entry of (await harness?.sandbox.list()) ?? []) {
    probePodman(["volume", "rm", "-f", `agents-run-${entry.runId}`])
  }
  await harness?.github.stop()
  api.stop()
  await db?.close()
  await postgres?.stop()
  rmSync(dataDir, { recursive: true, force: true })
})

const settled = (runId: string) =>
  until(
    `the run ${runId} ends`,
    async () => {
      const run = await getRun(db, runId)
      return run !== null &&
        ["succeeded", "failed", "cancelled"].includes(run.state)
        ? run
        : null
    },
    180_000
  )

test("image, effort and a follow-up on a copy of a succeeded run", async () => {
  const first = await harness.executor.submit({
    agentId: agent.id,
    trigger: { kind: "manual" },
  })
  const done: RunRecord = await settled(first.id)
  const ws = await getWorkspace(db, first.id)
  const events1 = await readEventsAfter(db, first.id, 0)
  console.log("first", done.state, done.failure, "workspace", ws?.state, ws?.sessionId)
  console.log("first events", JSON.stringify(events1.map((e) => e.type)))
  console.log("volumes", String(probePodman(["volume", "ls", "--format", "{{.Name}}"]).stdout))
  expect(done.state).toBe("succeeded")
  expect(ws?.sessionId).toBeTruthy()

  inject = false
  const sessionId = String(ws?.sessionId)
  const second = await harness.executor.submit({
    agentId: agent.id,
    trigger: {
      kind: "retry",
      detail: { from: "step", retryOfNumber: done.number, step: 1, reusedSteps: [] },
    },
    retryOf: first.id,
    fork: {
      sessionId,
      mapperState: { ...(done.mapperState as object), waitingTools: [] },
      events: [],
      steps: [],
    },
  })
  const done2 = await settled(second.id)
  const ws2 = await getWorkspace(db, second.id)
  const events2 = await readEventsAfter(db, second.id, 0)
  console.log("second", done2.state, done2.failure, "workspace", ws2?.state, ws2?.sessionId)
  console.log("second events", JSON.stringify(events2.map((e) => e.type)))
  console.log("order", JSON.stringify(harness.order))
  console.log("logs", JSON.stringify(harness.logs.slice(-20)))
  writeFileSync(
    join(out, "runs.json"),
    JSON.stringify({ first: done, ws, second: done2, ws2, events1, events2, order: harness.order, logs: harness.logs }, null, 2)
  )
}, 400_000)
