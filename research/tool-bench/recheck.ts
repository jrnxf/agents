// Runs the current hidden check again on the saved diffs of finished runs,
// for when a check changes after a batch. Each diff goes onto a fresh copy of
// the golden volume, so the check sees the same tree as the run left.
//
// Usage: bun research/tool-bench/recheck.ts <out dir> <task id>

import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { inRun, type ProxyInfo } from "./harness"
import { closeRun, openRun, runCheck } from "./suite"
import { taskById } from "./tasks"

const [out, taskId] = process.argv.slice(2)
const task = taskId ? taskById[taskId] : undefined
if (!out || !task) throw new Error("usage: recheck.ts <out dir> <task id>")

// No model runs here, so the proxy is a stub.
const proxy: ProxyInfo = { port: 0, socketDir: "" }
const root = join(out, "runs", task.id)
for (const run of readdirSync(root)) {
  const dir = join(root, run)
  const resultFile = join(dir, "result.json")
  if (!existsSync(resultFile)) continue
  const result = JSON.parse(readFileSync(resultFile, "utf8"))
  const runId = `bench-recheck-${task.id}-${run}`.slice(0, 100)
  try {
    await openRun(task, runId, "host", proxy)
    const apply = await inRun(runId, "cd /work/repo && git apply --whitespace=nowarn", readFileSync(join(dir, "diff.patch"), "utf8"))
    if (apply.code !== 0) throw new Error(`git apply: ${apply.stderr}`)
    const check = await runCheck(task, runId)
    if (!result.firstCheck) result.firstCheck = result.check
    result.check = check
    writeFileSync(resultFile, JSON.stringify(result, null, 2))
    console.log(`${run}: ${result.firstCheck.pass ? "PASS" : "FAIL"} -> ${check.pass ? "PASS" : "FAIL"}`)
  } finally {
    await closeRun(runId)
  }
}
