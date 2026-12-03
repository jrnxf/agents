// Proves each hidden check: it fails on the base, and it passes after the
// gold script. Usage: bun research/tool-bench/validate.ts [task id ...]

import { closeRun, openRun, runCheck } from "./suite"
import { tasksOfRound } from "./tasks"

const tasks = tasksOfRound(Number(process.env.BENCH_ROUND ?? "1") as 1 | 2)
const wanted = process.argv.slice(2)
const list = wanted.length > 0 ? tasks.filter((t) => wanted.includes(t.id)) : tasks
const noProxy = { port: 0, socketDir: "" }
await Promise.all(
  list.map(async (task) => {
    const runId = `bench-val-${task.id}`
    try {
      await openRun(task, runId, "host", noProxy)
      const base = await runCheck(task, runId)
      await openRun(task, runId, "host", noProxy)
      const gold = await runCheck(task, runId, `(${task.gold})`)
      const ok = !base.pass && gold.pass
      console.log(`== ${task.id}: ${ok ? "VALID" : "INVALID"} (base ${base.pass ? "pass" : "fail"} in ${Math.round(base.ms / 1000)} s, gold ${gold.pass ? "pass" : "fail"} in ${Math.round(gold.ms / 1000)} s)`)
      console.log(`-- base tail:\n${base.output.slice(-800)}\n-- gold tail:\n${gold.output.slice(-1500)}`)
    } catch (error) {
      console.log(`== ${task.id}: ERROR ${String(error)}`)
    } finally {
      await closeRun(runId)
    }
  })
)
