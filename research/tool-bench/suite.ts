// The steps of one bench run, shared by the validation and the runner.

import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { createContainer, IMAGE, inRun, podman, sandbox, type Arm, type ProxyInfo } from "./harness"
import { goldenRunId } from "./repos"
import type { Task } from "./tasks"

/** Makes the volume and the container of a run, then runs the task setup. */
export async function openRun(task: Task, runId: string, arm: Arm, proxy: ProxyInfo) {
  await closeRun(runId)
  await sandbox.copyVolume(goldenRunId(task.repo), runId, IMAGE)
  await createContainer(runId, arm, proxy)
  if (task.setup) {
    const r = await inRun(runId, `set -e\n${task.setup}`)
    if (r.code !== 0) throw new Error(`setup of ${task.id} failed:\n${r.stdout.slice(-3000)}\n${r.stderr.slice(-3000)}`)
  }
}

export async function closeRun(runId: string) {
  await sandbox.remove(runId).catch(() => {})
  await podman(["volume", "rm", "-f", `agents-run-${runId}`])
}

/** The diff of the work against the setup commit, with untracked files. */
export async function takeDiff(runId: string, outDir: string) {
  const r = await inRun(runId, "cd /work/repo && git add -A -N . >/dev/null 2>&1; git diff HEAD")
  writeFileSync(join(outDir, "diff.patch"), r.stdout)
  const files = new Set<string>()
  let added = 0
  let removed = 0
  for (const line of r.stdout.split("\n")) {
    if (line.startsWith("+++ b/")) files.add(line.slice(6))
    else if (line.startsWith("+") && !line.startsWith("+++")) added++
    else if (line.startsWith("-") && !line.startsWith("---")) removed++
  }
  return { files: files.size, added, removed, bytes: r.stdout.length }
}

/** Sends the hidden files in, then runs the hidden check. Exit 0 is a pass. */
export async function runCheck(task: Task, runId: string, extra = "") {
  for (const [name, text] of Object.entries(task.hidden ?? {})) {
    const w = await inRun(runId, `mkdir -p /tmp/hidden && cat > /tmp/hidden/${name}`, text)
    if (w.code !== 0) throw new Error(`hidden file ${name}: ${w.stderr}`)
  }
  const started = Date.now()
  const r = await inRun(runId, `set -e\n${extra}\n${task.check}`)
  return { pass: r.code === 0, code: r.code, ms: Date.now() - started, output: `${r.stdout}\n${r.stderr}`.slice(-4000) }
}

export function ensureDir(dir: string) {
  mkdirSync(dir, { recursive: true })
  return dir
}
