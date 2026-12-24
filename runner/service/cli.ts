// `agents-runner service install|remove|status [--json]` (runner spec 5.18).
// A machine with no Mac app of its own, such as a machine that the Mac app
// adds over SSH, installs the runner as a user service with it, with no
// sudo: a launch agent on macOS, a systemd user unit on Linux. With
// `--json`, it prints exactly one JSON line, for the Mac app to read.
import { existsSync } from "node:fs"
import { join } from "node:path"

import { makeLaunchAgent, type AgentStatus } from "../launchd/agent"
import { socketLink } from "../launchd/link"
import {
  defaultAgentsFolder,
  defaultDataFolder,
  SOCKET_FILE,
} from "../launchd/paths"
import { LABEL } from "../launchd/plist"
import { makeUserUnit } from "../systemd/unit"

const ACTIONS = ["install", "remove", "status"] as const
type Action = (typeof ACTIONS)[number]

export type ServiceDeps = {
  /** The compiled runner binary that runs the command, or null from source. */
  bundled: string | null
  platform?: NodeJS.Platform
  print?: (line: string) => void
}

type State = {
  installed: boolean
  status: AgentStatus
  socket: string
  /** Linux only: false means that a logout stops the runner. */
  linger: boolean | null
}

const USAGE = "Usage: agents-runner service install|remove|status [--json]"

function isAction(value: string | undefined): value is Action {
  return ACTIONS.some((action) => action === value)
}

/** The service of this OS, behind one shape. */
function serviceOf(platform: NodeJS.Platform, bundled: string | null) {
  const binary = () => {
    // From source, `process.execPath` is Bun itself, not a runner.
    if (bundled === null) {
      throw new Error(
        "Only a compiled runner binary installs itself as a service.",
      )
    }
    return bundled
  }
  if (platform === "linux") {
    const unit = () => makeUserUnit({ bundled: bundled ?? "" })
    return {
      install: () => makeUserUnit({ bundled: binary() }).install(),
      remove: () => unit().uninstall(),
      status: async (): Promise<State> => {
        const made = unit()
        return { ...(await made.status()), socket: made.socketPath }
      },
    }
  }
  if (platform === "darwin") {
    const data = process.env.AGENTS_RUNNER_DATA ?? defaultDataFolder()
    // The Mac app keeps the owner's "removed" setting. Here the owner's
    // command is the act, so nothing is removed before it.
    let removed = false
    const agent = (bundled: string) =>
      makeLaunchAgent({
        bundled,
        removed: { get: () => removed, set: (value) => (removed = value) },
        dataFolder: data,
      })
    return {
      install: () => agent(binary()).install(),
      remove: () => agent(bundled ?? "").uninstall(),
      status: async (): Promise<State> => {
        const socket = join(data, SOCKET_FILE)
        const up = await socketLink(socket).info()
        return {
          installed: existsSync(join(defaultAgentsFolder(), `${LABEL}.plist`)),
          status: up ? "up" : "down",
          socket,
          linger: null,
        }
      },
    }
  }
  return null
}

export async function runService(
  args: readonly string[],
  deps: ServiceDeps,
): Promise<number> {
  const print = deps.print ?? ((line: string) => console.log(line))
  const platform = deps.platform ?? process.platform
  const json = args.includes("--json")
  const [action, ...rest] = args.filter((arg) => arg !== "--json")
  if (!isAction(action) || rest.length > 0) {
    print(json ? JSON.stringify({ ok: false, error: USAGE }) : USAGE)
    return 2
  }
  const fail = (error: string) => {
    print(
      json ? JSON.stringify({ ok: false, action, os: platform, error }) : error,
    )
    return 1
  }
  const service = serviceOf(platform, deps.bundled)
  if (service === null)
    return fail("A runner service runs on macOS and Linux only.")
  try {
    if (action === "install") await service.install()
    if (action === "remove") await service.remove()
    const state = await service.status()
    if (json) {
      print(JSON.stringify({ ok: true, action, os: platform, ...state }))
    } else {
      print(`The runner is ${state.status}. Its socket is ${state.socket}.`)
      if (!state.installed) print("No service of the runner is installed.")
      if (state.linger === false) {
        print("Linger is off, so the runner stops at the last logout.")
      }
    }
    return 0
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error))
  }
}
