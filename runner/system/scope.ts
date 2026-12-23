// A scope of the user manager of systemd for each Claude Code process on
// Linux (runner issue 25). The kernel keeps each process that a process of
// the scope starts in its cgroup, also after setsid(), a double fork or a
// closed descriptor. So one write to `cgroup.kill` ends every process of the
// agent, from outside its sandbox. macOS has no such boundary, so this file
// does nothing there.
//
// The host already starts a scope this way for the intake of a bundle
// (`platform/repo/mirror.ts`). A system unit gives a process no
// XDG_RUNTIME_DIR, and systemd-run finds the user manager there.

import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { systemTool } from "./tools"

/** The name of each scope of the runner, as the driver writes it. */
export const scopeForm = /^agents-runner-[0-9a-f-]{36}\.scope$/

/**
 * The time limit of each call to systemd. A user manager that stalls holds
 * no start and no end longer than this, as `markCapMs` does for `lsof`. A
 * call past it counts as no scope.
 */
const systemdCapMs = 2_000

/** The folder of the user manager's bus, as `mirror.ts` finds it. */
function runtimeDir(): string {
  return process.env.XDG_RUNTIME_DIR ?? `/run/user/${process.getuid?.() ?? 0}`
}

function systemdEnv(): Record<string, string> {
  return { PATH: process.env.PATH ?? "", XDG_RUNTIME_DIR: runtimeDir() }
}

let probed: boolean | null = null

/** Starts one empty scope, once for each runner. */
function probe(): boolean {
  if (probed !== null) return probed
  probed = false
  if (process.platform !== "linux") return probed
  if (!existsSync("/sys/fs/cgroup/cgroup.controllers")) return probed
  const run = systemTool("systemd-run")
  // spawnSync throws when the program is missing, so look first.
  if (!existsSync(run)) return probed
  const result = Bun.spawnSync(
    [run, "--user", "--scope", "--quiet", "--collect", "true"],
    {
      env: systemdEnv(),
      stdout: "ignore",
      stderr: "ignore",
      timeout: systemdCapMs,
      killSignal: "SIGKILL",
    },
  )
  probed = result.success && result.exitedDueToTimeout !== true
  return probed
}

/**
 * Whether this start can run in a scope of the user manager: Linux with
 * cgroup v2, a systemd-run of the system, and a user manager that answers.
 * The first call starts one empty scope to find out. Each call also checks
 * that the bus of the user manager is still there: with no linger, the user
 * manager stops with the last login session, and systemd removes its runtime
 * folder. Then the driver starts Claude Code with no scope, as before the
 * scope, and a turn does not fail at `systemd-run`.
 */
export function canStartScope(): boolean {
  return probe() && existsSync(join(runtimeDir(), "bus"))
}

/**
 * The command that runs `command` in the scope `unit`. systemd-run moves
 * itself into the scope and then runs the command in its own process, so the
 * id of the process stays the id that the caller started.
 */
export function scopeCommand(
  unit: string,
  command: string,
  args: string[],
): { command: string; args: string[]; env: Record<string, string> } {
  return {
    command: systemTool("systemd-run"),
    args: [
      "--user",
      "--scope",
      "--quiet",
      "--collect",
      `--unit=${unit}`,
      "--",
      command,
      ...args,
    ],
    env: { XDG_RUNTIME_DIR: runtimeDir() },
  }
}

/**
 * The cgroup of a scope of the runner user: its path, "gone" when systemd
 * knows no such scope, or null when systemctl fails or runs past its limit.
 */
async function controlGroup(
  unit: string,
  log: (line: string) => void,
): Promise<string | "gone" | null> {
  try {
    const show = Bun.spawn(
      [
        systemTool("systemctl"),
        "--user",
        "show",
        "--property=ControlGroup",
        "--value",
        unit,
      ],
      {
        stdout: "pipe",
        stderr: "ignore",
        env: systemdEnv(),
        timeout: systemdCapMs,
        killSignal: "SIGKILL",
      },
    )
    const path = (await new Response(show.stdout).text()).trim()
    const code = await show.exited
    if (code !== 0) {
      log(
        `runner: systemctl show of the scope ${unit} ended with ${show.signalCode ?? `exit code ${code}`}`,
      )
      return null
    }
    return path === "" ? "gone" : path
  } catch (error) {
    log(`runner: systemctl show of the scope ${unit} failed: ${String(error)}`)
    return null
  }
}

/**
 * The ids in a cgroup and in each cgroup below it, or null when the cgroup is
 * gone. A process of the agent can make a child cgroup of the scope.
 */
function cgroupProcs(folder: string): number[] | null {
  let ids: number[]
  try {
    ids = readFileSync(join(folder, "cgroup.procs"), "utf8")
      .split("\n")
      .filter((line) => line !== "")
      .map(Number)
  } catch {
    return null
  }
  try {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      if (entry.isDirectory())
        ids.push(...(cgroupProcs(join(folder, entry.name)) ?? []))
    }
  } catch {
    // The cgroup is gone.
  }
  return ids
}

/**
 * Ends each process in the scope `unit` and waits until its cgroup is empty
 * or gone, up to `deadline`. It resolves with true when no process of the
 * scope is left, and with false when the runner could not end the scope. It
 * ends only a scope in the form of the driver, in a cgroup under the user
 * manager of the runner user whose last part is the unit. A kernel before
 * Linux 5.14 has no `cgroup.kill`, so it then ends each process that the
 * `cgroup.procs` of the scope and of each cgroup below it names, again until
 * none is left. On macOS no scope exists, so it does nothing.
 */
export async function killScope(
  unit: string,
  deadline: number,
  log: (line: string) => void,
): Promise<boolean> {
  if (process.platform !== "linux") return true
  if (!scopeForm.test(unit)) {
    log(`runner: ${JSON.stringify(unit)} is not a scope of the runner`)
    return false
  }
  const path = await controlGroup(unit, log)
  if (path === "gone") return true
  if (path === null) return false
  const uid = process.getuid?.() ?? 0
  const base = `/user.slice/user-${uid}.slice/user@${uid}.service/`
  if (!path.startsWith(base) || !path.endsWith(`/${unit}`)) {
    log(
      `runner: the scope ${unit} is in the cgroup ${path}, outside the user manager, so the runner does not end it`,
    )
    return false
  }
  const folder = join("/sys/fs/cgroup", path)
  const kill = join(folder, "cgroup.kill")
  const hasKill = existsSync(kill)
  while (true) {
    try {
      if (hasKill) writeFileSync(kill, "1")
      else {
        for (const pid of cgroupProcs(folder) ?? []) {
          try {
            process.kill(pid, "SIGKILL")
          } catch {
            // It ended.
          }
        }
      }
    } catch {
      // The cgroup is gone.
    }
    const left = cgroupProcs(folder)
    if (left === null || left.length === 0) return true
    if (Date.now() > deadline) return false
    await Bun.sleep(20)
  }
}
