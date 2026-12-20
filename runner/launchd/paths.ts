import {
  RUNNER_DATA_FOLDER,
  RUNNER_SOCKET_FILE,
} from "@jrnxf/agents/chat/protocol"
// The folders of the runner on a Mac. The data folder and the socket name
// come from the chat protocol, which the shell reads too.
import { homedir } from "node:os"
import { join } from "node:path"

/** The data folder of runner spec 5.2: the store, the socket, the binary. */
export function defaultDataFolder(home = homedir()): string {
  return join(home, ...RUNNER_DATA_FOLDER)
}

/** The log folder of issue 07, item 6. */
export function defaultLogFolder(home = homedir()): string {
  return join(home, "Library", "Logs", "agents")
}

/** The folder of per-user launch agents (`launchd.plist(5)`, "FILES"). */
export function defaultAgentsFolder(home = homedir()): string {
  return join(home, "Library", "LaunchAgents")
}

/** The name of the socket file in the data folder (issue 08, pick 1). */
export const SOCKET_FILE = RUNNER_SOCKET_FILE

/** The installed binary in its folder (issue 07, pick 2). */
export const BINARY_FILE = "agents-runner"

/**
 * The marker of an update that still has to restart the runner (issue 07,
 * item 5), in the binary folder.
 */
export const MARKER_FILE = "update-pending"
