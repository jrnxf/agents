// Where an app finds the runner of a Mac: its data folder, its socket and
// the path of the bridge of the shell. The runner, the shell and the web UI
// each read them here, so the three sides cannot drift. Plain constants: no
// `node:` module, so the web UI can import them too.

/**
 * The data folder of the runner (runner spec 5.2), as the parts of a path
 * under the home folder: the store, the socket and the binary live there.
 */
export const RUNNER_DATA_FOLDER = [
  "Library",
  "Application Support",
  "agents",
  "runner",
] as const

/** The name of the socket file in the data folder (issue 08, pick 1). */
export const RUNNER_SOCKET_FILE = "runner.sock"

/**
 * The path of the bridge to the runner in the window of the shell (desktop
 * shell spec 5.3). The window reads the runner at `app://app/runner/…`.
 */
export const BRIDGE_PATH = "/runner"

/**
 * Why the runner does not answer (desktop shell spec 5.5). The bridge sends
 * it as `reason` in the body of a 503, next to `code` and `message`.
 */
export const RUNNER_REASONS = [
  "starting",
  "stopping",
  "updating",
  "not-running",
  "removed",
] as const

export type RunnerReason = (typeof RUNNER_REASONS)[number]

/** The reason of a 503 body, or null for any other value. */
export function runnerReasonOf(value: unknown): RunnerReason | null {
  return RUNNER_REASONS.find((reason) => reason === value) ?? null
}
