// The service process of platform/main.test.ts: platform/main.ts with the
// agent of tests/fixtures/stop-agents, and the fake claude binary that
// FAKE_CLAUDE names. No model runs.
import { join } from "node:path"

import { startService, stopOnSignals } from "@/platform/main"

const executable = process.env.FAKE_CLAUDE
if (executable === undefined || executable === "") {
  throw new Error("The stop service needs FAKE_CLAUDE.")
}

const service = await startService({
  env: process.env,
  agentsDir: join(import.meta.dir, "../fixtures/stop-agents"),
  staticDir: join(import.meta.dir, "../../web/dist"),
  executable,
  log: (line) => console.log(line),
})
console.log(`ready ${service.url} recovered=${service.recovered.join(",")}`)
stopOnSignals(service, { log: (line) => console.log(line) })
