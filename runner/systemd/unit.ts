// The systemd user unit of the runner on Linux (runner spec 5.18), the
// twin of the launch agent on macOS (`runner/launchd/agent.ts`). The
// `service` command of the runner installs it with no sudo: the unit lives
// in the config folder of the user, and `systemctl --user` starts it.
//
// The user manager runs while the user has a session. Without linger, it
// stops at the last logout, and the runner with it. The command does not
// turn linger on: `status` reports it, and the owner decides.
import { execFile } from "node:child_process"
import { randomUUID } from "node:crypto"
import { existsSync } from "node:fs"
import {
  chmod,
  copyFile,
  mkdir,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises"
import { homedir } from "node:os"
import { isAbsolute, join, resolve } from "node:path"

import { systemClock, type AgentStatus, type Clock } from "../launchd/agent"
import { socketLink, type RunnerLink } from "../launchd/link"
import {
  BINARY_FILE,
  defaultDataFolder,
  defaultLogFolder,
  SOCKET_FILE,
} from "../launchd/paths"
import { EXIT_TIMEOUT_S, THROTTLE_S } from "../launchd/plist"
import { systemTool } from "../system/tools"

/** The name of the unit. "agents" stays until the final name (decision 0014). */
export const UNIT_NAME = "agents-runner.service"

/** Runs `systemctl --user` with these arguments, and gives its exit status. */
export type Systemctl = (args: readonly string[]) => Promise<number>

/** Runs a program, and gives its stdout, or null when it fails. */
export type ReadCommand = (argv: readonly string[]) => Promise<string | null>

type Env = Readonly<Record<string, string | undefined>>

export type UserUnitOptions = {
  /** The runner binary to install: the running binary of the command. */
  bundled: string
  home?: string
  env?: Env
  systemctl?: Systemctl
  read?: ReadCommand
  link?: RunnerLink
  clock?: Clock
  uid?: number
}

export type UnitState = {
  /** The unit file exists. */
  installed: boolean
  status: AgentStatus
  /** The linger of the user: false means that a logout stops the runner. */
  linger: boolean | null
}

export type UserUnit = {
  readonly unitPath: string
  readonly socketPath: string
  /** Copies the binary, writes the unit, enables it and (re)starts it. */
  install(): Promise<AgentStatus>
  status(): Promise<UnitState>
  /** Stops and disables the unit, and removes it and the binary. The store stays. */
  uninstall(): Promise<void>
}

export class UnitError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "UnitError"
  }
}

/** The poll of the socket after a start, in ms. */
const POLL_MS = 250

function statusOf(error: unknown): number {
  if (error === null) return 0
  const code = (error as { code?: unknown }).code
  return typeof code === "number" ? code : 1
}

export const systemSystemctl: Systemctl = (args) =>
  new Promise((done) => {
    execFile(systemTool("systemctl"), ["--user", ...args], (error) => {
      done(statusOf(error))
    })
  })

const systemRead: ReadCommand = ([name = "", ...args]) =>
  new Promise((done) => {
    execFile(systemTool(name), args, (error, stdout) => {
      done(error === null ? stdout : null)
    })
  })

/**
 * One word of `ExecStart`, in double quotes (`systemd.syntax(7)`): `\` and
 * `"` take a backslash, a `%` specifier and a `$` variable are doubled, so
 * the path stays as it is. A path with a line break cannot be a word.
 */
export function execWord(path: string): string {
  if (!isAbsolute(path) || /[\n\r]/.test(path)) {
    throw new UnitError(
      `The runner path ${JSON.stringify(path)} cannot go in a unit.`,
    )
  }
  const escaped = path
    .replaceAll("\\", "\\\\")
    .replaceAll('"', '\\"')
    .replaceAll("%", "%%")
    .replaceAll("$", () => "$$")
  return `"${escaped}"`
}

/**
 * The unit text. It holds no `Environment=` line: the runner reads the
 * `PATH` of the login shell itself (`runner/launchd/shell-path.ts`).
 * - `Restart=on-failure`, as the `KeepAlive` of the plist: a runner that
 *   stops a loop of failed starts exits 0 and stays down (runner issue 27).
 * - `KillMode=mixed`: a stop sends `SIGTERM` to the runner only, so it
 *   suspends its turns and the next start resumes them (spec 5.5).
 */
export function makeUnit(program: string): string {
  return [
    "# Written by `agents-runner service install` (runner spec 5.18).",
    "[Unit]",
    "Description=agents runner",
    "",
    "[Service]",
    `ExecStart=${execWord(program)}`,
    "Restart=on-failure",
    `RestartSec=${THROTTLE_S}`,
    "KillMode=mixed",
    `TimeoutStopSec=${EXIT_TIMEOUT_S}`,
    "",
    "[Install]",
    "WantedBy=default.target",
    "",
  ].join("\n")
}

/** The folder of user units (`systemd.unit(5)`, "User Unit Search Path"). */
export function unitFolder(home: string, env: Env): string {
  const set = env.XDG_CONFIG_HOME
  const config =
    set !== undefined && isAbsolute(set) ? set : join(home, ".config")
  return join(config, "systemd", "user")
}

/** Writes a temporary file in the same folder, then renames it over the path. */
async function replace(
  path: string,
  write: (temp: string) => Promise<void>,
  mode: number,
) {
  const temp = `${path}.${randomUUID()}.tmp`
  try {
    await write(temp)
    await chmod(temp, mode)
    await rename(temp, path)
  } catch (error) {
    await rm(temp, { force: true })
    throw error
  }
}

export function makeUserUnit(options: UserUnitOptions): UserUnit {
  const home = options.home ?? homedir()
  const env = options.env ?? process.env
  const systemctl = options.systemctl ?? systemSystemctl
  const read = options.read ?? systemRead
  const clock = options.clock ?? systemClock
  const uid = options.uid ?? process.getuid?.() ?? 0
  const dataFolder =
    env.AGENTS_RUNNER_DATA ?? defaultDataFolder(home, "linux", env)
  const logFolder =
    env.AGENTS_RUNNER_LOGS ?? defaultLogFolder(home, "linux", env)
  const unitPath = join(unitFolder(home, env), UNIT_NAME)
  const socketPath = join(dataFolder, SOCKET_FILE)
  const link = options.link ?? socketLink(socketPath)

  async function must(args: readonly string[]) {
    const status = await systemctl(args)
    if (status !== 0) {
      throw new UnitError(
        `systemctl --user ${args.join(" ")} failed with status ${status}. A user manager must run for this user: sign in over SSH or on the console, not with su.`,
      )
    }
  }

  async function waitUp(): Promise<AgentStatus> {
    const deadline = clock.now() + (THROTTLE_S + 10) * 1_000
    for (;;) {
      if (await link.info()) return "up"
      if (clock.now() >= deadline) return "down"
      await clock.sleep(POLL_MS)
    }
  }

  async function install(): Promise<AgentStatus> {
    await mkdir(dataFolder, { recursive: true, mode: 0o700 })
    // The unit names the real path, so a link on the way to the data
    // folder that changes later cannot point systemd at another binary.
    const real = await realpath(dataFolder)
    const binFolder = join(real, "bin")
    const binPath = join(binFolder, BINARY_FILE)
    await mkdir(binFolder, { recursive: true, mode: 0o700 })
    if (resolve(options.bundled) !== binPath) {
      await replace(binPath, (temp) => copyFile(options.bundled, temp), 0o755)
    }
    await mkdir(join(unitPath, ".."), { recursive: true })
    await replace(unitPath, (temp) => writeFile(temp, makeUnit(binPath)), 0o644)
    await mkdir(logFolder, { recursive: true, mode: 0o700 })
    await must(["daemon-reload"])
    await must(["enable", UNIT_NAME])
    // A restart starts a stopped unit too, and makes a running one run the
    // binary that this install copied. One unit holds one runner.
    await must(["restart", UNIT_NAME])
    return waitUp()
  }

  async function linger(): Promise<boolean | null> {
    const out = await read([
      "loginctl",
      "show-user",
      String(uid),
      "--property=Linger",
      "--value",
    ])
    const value = out?.trim()
    return value === "yes" ? true : value === "no" ? false : null
  }

  async function status(): Promise<UnitState> {
    const [up, lingers] = await Promise.all([link.info(), linger()])
    return {
      installed: existsSync(unitPath),
      status: up ? "up" : "down",
      linger: lingers,
    }
  }

  async function uninstall() {
    if (existsSync(unitPath)) await must(["disable", "--now", UNIT_NAME])
    await rm(unitPath, { force: true })
    const real = existsSync(dataFolder)
      ? await realpath(dataFolder)
      : dataFolder
    await rm(join(real, "bin", BINARY_FILE), { force: true })
    await must(["daemon-reload"])
  }

  return { unitPath, socketPath, install, status, uninstall }
}
