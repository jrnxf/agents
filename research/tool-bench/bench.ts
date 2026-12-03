// Runs a batch of the bench. Each job is one task and one repeat. It runs
// every arm in turn, and the arm order swaps from job to job, so neither arm
// always goes first. A run with a result.json already is skipped, so a batch
// can resume.
//
// Usage: bun research/tool-bench/bench.ts <out dir> --reps 1 [--from 1]
//        [--tasks a,b] [--arms host,sandbox] [--jobs 3] [--round 1]

import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { parseArgs } from "node:util"

import { runArm, scanForToken, startProxy, type Arm } from "./harness"
import { closeRun, ensureDir, openRun, runCheck, takeDiff } from "./suite"
import { tasksOfRound } from "./tasks"

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    reps: { type: "string", default: "1" },
    from: { type: "string", default: "1" },
    tasks: { type: "string" },
    arms: { type: "string", default: "host,sandbox" },
    jobs: { type: "string", default: "3" },
    round: { type: "string", default: "1" },
  },
})
const out = positionals[0]
if (!out) throw new Error("usage: bench.ts <out dir> [options]")
ensureDir(out)
const arms = values.arms!.split(",") as Arm[]
const tasks = tasksOfRound(Number(values.round) as 1 | 2)
const chosen = values.tasks ? tasks.filter((t) => values.tasks!.split(",").includes(t.id)) : tasks
const first = Number(values.from)
const last = first + Number(values.reps) - 1

const jobs: { task: (typeof tasks)[number]; rep: number; order: Arm[] }[] = []
for (let rep = first; rep <= last; rep++) {
  chosen.forEach((task, i) => {
    // Rotate the arms, so each arm goes first, second and third equally often.
    const k = (rep + i) % arms.length
    const order = [...arms.slice(k), ...arms.slice(0, k)]
    jobs.push({ task, rep, order })
  })
}

const proxy = await startProxy(ensureDir(join(out, `proxy-${Date.now().toString(36)}`)))
const log = (line: string) => {
  const text = `${new Date().toISOString()} ${line}`
  console.log(text)
  appendFileSync(join(out, "bench.log"), `${text}\n`)
}

async function runOne(task: (typeof tasks)[number], arm: Arm, rep: number) {
  const dir = ensureDir(join(out, "runs", task.id, `${arm}-r${rep}`))
  if (existsSync(join(dir, "result.json"))) return
  const runId = `bench-${task.id}-${arm}-r${rep}`.slice(0, 100)
  const transcript = join(dir, "transcript.jsonl")
  writeFileSync(transcript, "")
  log(`start ${task.id} ${arm} r${rep}`)
  try {
    await openRun(task, runId, arm, proxy)
    const record = await runArm({
      arm,
      task: task.id,
      runId,
      prompt: task.prompt,
      proxy,
      outDir: dir,
      onMessage: (m) => appendFileSync(transcript, `${JSON.stringify(m)}\n`),
    })
    const diff = await takeDiff(runId, dir)
    const check = await runCheck(task, runId)
    const leak = await scanForToken(proxy.adminSocket, readFileSync(transcript, "utf8"))
    const result = { ...record, rep, kind: task.kind, diff, check, leak }
    writeFileSync(join(dir, "result.json"), JSON.stringify(result, null, 2))
    log(
      `done ${task.id} ${arm} r${rep}: ${check.pass ? "PASS" : "FAIL"} $${record.costUsd?.toFixed(2)} ${record.numTurns} turns ${Math.round(record.wallMs / 1000)} s${record.hitLimit ? ` limit=${record.hitLimit}` : ""}${record.error ? ` error=${record.error}` : ""}`
    )
  } catch (error) {
    writeFileSync(join(dir, "infra-error.txt"), String(error instanceof Error ? error.stack : error))
    log(`infra error ${task.id} ${arm} r${rep}: ${String(error).slice(0, 300)}`)
  } finally {
    await closeRun(runId)
  }
}

let next = 0
async function worker() {
  while (next < jobs.length) {
    const job = jobs[next++]!
    for (const arm of job.order) await runOne(job.task, arm, job.rep)
  }
}
try {
  await Promise.all(Array.from({ length: Number(values.jobs) }, worker))
} finally {
  proxy.stop()
}
log("batch done")
