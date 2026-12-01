// The boundary between the platform and the sandbox of a run (M4 6.2). The
// tools and the executor know only these types. Two implementations sit
// behind them: podman.ts, the only module that starts Podman, and fake.ts,
// which keeps files in memory so every test below the container level is free.

/** The limits of one sandbox (M4 6.9). The disk limit is checked by the service. */
export type SandboxLimits = {
  memoryMb: number
  cpus: number
  pids: number
  diskMb: number
}

/**
 * The way out of a sandbox (M4 6.8): a host folder that holds the Unix socket
 * of the egress proxy of the run, as `EGRESS_SOCKET`. With none, the sandbox
 * has no egress at all.
 */
export type SandboxEgress = {
  socketDir: string
}

export type SandboxSpec = {
  image: string
  limits: SandboxLimits
  egress?: SandboxEgress
}

/** The file name of the socket of the egress proxy in its folder. */
export const EGRESS_SOCKET = "proxy.sock"

/** The limits of one command. The wrapper in the container enforces the time. */
export type ExecLimits = {
  timeoutSeconds: number
}

/**
 * The state of one command, read from its record under /work/logs/<callId>
 * (M4 6.5). `lost` means a record with no exit code and no process: the host
 * stopped, or the container was killed. `none` means no record at all: the
 * command never started. `timedOut` says that the command was killed at its
 * time limit. The output is the log of the command, with its middle cut when
 * it is longer than a status gives.
 */
export type CommandStatus =
  | { state: "running"; output: string }
  | {
      state: "ended"
      exitCode: number
      timedOut: boolean
      durationMs: number
      output: string
    }
  | { state: "lost"; output: string }
  | { state: "none" }

/** One container or volume with the prefix of the platform, for the sweeper. */
export type SandboxEntry = {
  kind: "container" | "volume"
  runId: string
  createdAt: Date
}

export interface Sandbox {
  /** Makes the volume and the container of a run, and starts the container. */
  create(runId: string, spec: SandboxSpec): Promise<void>
  /** Starts the container again after a wait or a reboot. */
  start(runId: string): Promise<void>
  /** Stops the container and keeps the volume. */
  stop(runId: string): Promise<void>
  /** Starts one command detached, with a record under /work/logs/<callId>. */
  exec(
    runId: string,
    callId: string,
    command: string,
    limits: ExecLimits
  ): Promise<void>
  status(runId: string, callId: string): Promise<CommandStatus>
  /** Stops one command, or with no callId every command of the run. */
  kill(runId: string, callId?: string): Promise<void>
  /** The bytes of a file in the volume, or undefined when it does not exist. */
  readFile(runId: string, path: string): Promise<Uint8Array | undefined>
  writeFile(runId: string, path: string, bytes: Uint8Array): Promise<void>
  /** Copies the volume of one run into a new run, for a retry (M4 6.5). */
  copyVolume(fromRunId: string, toRunId: string): Promise<void>
  /** Deletes the container and the volume. Nothing to delete is not an error. */
  remove(runId: string): Promise<void>
  list(): Promise<SandboxEntry[]>
}

/** The prefix that the sweeper finds orphans by (M4 6.6). */
export const SANDBOX_PREFIX = "agents-run-"

/** The name of the container and of the volume of a run. */
export function sandboxName(runId: string): string {
  return `${SANDBOX_PREFIX}${runId}`
}

export class SandboxError extends Error {
  constructor(
    readonly code: "no_sandbox" | "exists" | "stopped" | "no_image",
    message: string
  ) {
    super(message)
    this.name = "SandboxError"
  }
}
