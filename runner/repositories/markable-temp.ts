// A folder that can hold a trust mark, for the tests. A mark refuses a folder
// below a folder that another user can write, and each folder in the temp
// folder (runner spec 5.11), so the tests make their folders in the home
// folder.
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
} from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

let root: string | undefined

/** True when a process with the id `pid` runs. */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as { code?: string }).code === "EPERM"
  }
}

/**
 * A private folder of this test process in the home folder, which can hold a
 * mark. The tests remove what they make in it. `bun test` sends no `exit`
 * event, so the folder of a run that ended stays until the next run removes
 * it: each run removes the folders of the processes that are gone. A signal
 * that ends the run (`SIGINT`, `SIGTERM`, `SIGHUP`) removes it at once.
 */
export function markableHomeDir(): string {
  if (root !== undefined) return root
  const parent = join(homedir(), ".cache", "agents-runner-tests")
  mkdirSync(parent, { recursive: true, mode: 0o700 })
  for (const name of readdirSync(parent)) {
    const pid = /^run-(\d+)-/.exec(name)?.[1]
    if (pid !== undefined && !alive(Number(pid))) {
      rmSync(join(parent, name), { recursive: true, force: true })
    }
  }
  const made = realpathSync(mkdtempSync(join(parent, `run-${process.pid}-`)))
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    process.once(signal, () => {
      rmSync(made, { recursive: true, force: true })
      process.kill(process.pid, signal)
    })
  }
  root = made
  return made
}

/** The folder in which a test makes folders that it marks (`markableHomeDir`). */
export function markableTempdir(): string {
  return markableHomeDir()
}
