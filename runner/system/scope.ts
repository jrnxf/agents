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

import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { systemTool } from "./tools"

/** The folder of the user manager's bus, as `mirror.ts` finds it. */
function runtimeDir(): string {
  return process.env.XDG_RUNTIME_DIR ?? `/run/user/${process.getuid?.() ?? 0}`
}

let canStart: boolean | null = null

/**
 * Whether this machine can start a scope of the user manager: Linux with
 * cgroup v2, a systemd-run of the system, and a user manager that answers.
 * It starts one empty scope to find out, once for each runner. With no user
 * manager (a machine with no login session and no linger), it is false, and
 * the end of a group works as before the scope.
 */
export function canStartScope(): boolean {
  if (canStart !== null) return canStart
  canStart = false
  if (process.platform !== "linux") return canStart
  if (!existsSync("/sys/fs/cgroup/cgroup.controllers")) return canStart
  const run = systemTool("systemd-run")
  // spawnSync throws when the program is missing, so look first.
  if (!existsSync(run)) return canStart
  canStart = Bun.spawnSync(
    [run, "--user", "--scope", "--quiet", "--collect", "true"],
    {
      env: { PATH: process.env.PATH ?? "", XDG_RUNTIME_DIR: runtimeDir() },
      stdout: "ignore",
      stderr: "ignore",
    },
  ).success
  return canStart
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

/** The cgroup of a scope of the runner user, or null when it is gone. */
async function controlGroup(unit: string): Promise<string | null> {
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
      env: { PATH: process.env.PATH ?? "", XDG_RUNTIME_DIR: runtimeDir() },
    },
  )
  const path = (await new Response(show.stdout).text()).trim()
  await show.exited
  return path === "" ? null : path
}

/** The ids in a cgroup, or null when the cgroup is gone. */
function cgroupProcs(folder: string): number[] | null {
  try {
    return readFileSync(join(folder, "cgroup.procs"), "utf8")
      .split("\n")
      .filter((line) => line !== "")
      .map(Number)
  } catch {
    return null
  }
}

/**
 * Ends each process in the scope `unit` and waits until its cgroup is empty
 * or gone, up to `deadline`. It resolves with true when no process is left.
 * It ends only a cgroup under the user manager of the runner user whose last
 * part is the unit. A kernel before Linux 5.14 has no `cgroup.kill`, so it
 * then ends each process that `cgroup.procs` names, again until none is left.
 */
export async function killScope(
  unit: string,
  deadline: number,
  log: (line: string) => void,
): Promise<boolean> {
  const path = await controlGroup(unit)
  if (path === null) return true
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
