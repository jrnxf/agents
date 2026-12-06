// The service process of the kill check of tests/live/sandbox.live.ts: the
// harness of sandbox-harness.ts in its own process, so the test can kill it
// with SIGKILL while `claude` runs a command in the sandbox. A new process on
// the same database and data dir then recovers the run.
//
// LIVE_MODE "submit" submits one run of the agent and prints its id.
// LIVE_MODE "recover" recovers the runs that a kill left in `running`. Each
// kill and each attach of the sandbox goes into LIVE_ORDER_FILE, with the
// command lines in the container just before the kill.
import { appendFileSync } from "node:fs"

import { sleeperAgent } from "./sandbox-agents"
import { processesOf, startHarness } from "./sandbox-harness"
import { createDb } from "@/platform/db/pool"

const need = (name: string): string => {
  const value = process.env[name]
  if (value === undefined || value === "") throw new Error(`No ${name}.`)
  return value
}

const db = createDb(need("DATABASE_URL"))
const orderFile = need("LIVE_ORDER_FILE")
const harness = startHarness({
  db,
  agents: [sleeperAgent],
  dataDir: need("LIVE_DATA_DIR"),
  bare: need("LIVE_BARE"),
  instance: need("LIVE_INSTANCE"),
  before: async (step, runId) => {
    if (step !== "kill") return
    const lines = processesOf(runId).filter((line) =>
      /claude|sleep|Bun/.test(line),
    )
    appendFileSync(orderFile, `before-kill ${JSON.stringify(lines)}\n`)
  },
  onOrder: (step) => appendFileSync(orderFile, `${step}\n`),
})

if (need("LIVE_MODE") === "recover") {
  const report = await harness.executor.recover()
  console.log(`ready - recovered=${report.recovered.join(",")}`)
} else {
  await harness.executor.recover()
  const run = await harness.executor.submit({
    agentId: sleeperAgent.id,
    trigger: { kind: "manual" },
  })
  // spawnService of tests/support/service-process.ts reads only this line,
  // so the new run goes in its `recovered` field. Nothing was recovered.
  console.log(`ready - recovered=${run.id}`)
}
// The test kills or stops this process. Nothing else ends it.
await new Promise(() => {})
