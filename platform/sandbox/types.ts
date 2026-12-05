// The boundary between the platform and the sandbox of a run (M4 6.2). The
// tools and the executor know only these types. Two implementations sit
// behind them: podman.ts, the only module that starts Podman, and fake.ts,
// which keeps files in memory so every test below the container level is free.

import type { Readable, Writable } from "node:stream"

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

/**
 * The way to the model API (M4 6.11): a host folder that holds the Unix
 * socket of the model proxy of the run, as `MODEL_SOCKET`. A relay on the
 * loopback of the container carries port `MODEL_PORT` to it. With none, the
 * sandbox cannot reach the model.
 */
export type SandboxModel = {
  socketDir: string
}

export type SandboxSpec = {
  image: string
  limits: SandboxLimits
  egress?: SandboxEgress
  model?: SandboxModel
}

/** The file name of the socket of the egress proxy in its folder. */
export const EGRESS_SOCKET = "proxy.sock"

/** The file name of the socket of the model proxy in its folder. */
export const MODEL_SOCKET = "model.sock"

/** The port of the relay to the model proxy, on the loopback of a sandbox. */
export const MODEL_PORT = 3129

/**
 * The image label that holds the version of the `claude` binary in the image
 * (M4 6.12). The service compares it with the version of its SDK.
 */
export const CLAUDE_LABEL = "agents.claude"

/**
 * One process in the container, with its standard input and output open to
 * the service (M4 6.2). Its shape is the `SpawnedProcess` of the Agent SDK,
 * which a Node `ChildProcess` already has.
 */
export interface AttachedProcess {
  stdin: Writable
  stdout: Readable
  readonly killed: boolean
  readonly exitCode: number | null
  readonly signalCode?: NodeJS.Signals | null
  kill(signal: NodeJS.Signals): boolean
  on(
    event: "exit",
    listener: (code: number | null, signal: NodeJS.Signals | null) => void
  ): void
  on(event: "error", listener: (error: Error) => void): void
  once(
    event: "exit",
    listener: (code: number | null, signal: NodeJS.Signals | null) => void
  ): void
  once(event: "error", listener: (error: Error) => void): void
  off(
    event: "exit",
    listener: (code: number | null, signal: NodeJS.Signals | null) => void
  ): void
  off(event: "error", listener: (error: Error) => void): void
}

export type AttachOptions = {
  /** The whole env of the process. Nothing of the env of the service passes. */
  env: Record<string, string>
  /** The working folder in the container. */
  cwd: string
}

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
  /**
   * True when the container of a run fits `spec`: it was made from the image
   * that `spec.image` names now, by its id, and it has the mount and the relay
   * of the model proxy of `spec`, or none when `spec` has no model. False when
   * the run has no container, or when the image is not on the machine.
   */
  fits(runId: string, spec: SandboxSpec): Promise<boolean>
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
  /**
   * Stops one command, or with no callId every process of the run: each
   * command, the attached process and every process that they left.
   */
  kill(runId: string, callId?: string): Promise<void>
  /**
   * Starts one process in the running container of a run, as its user, with
   * its standard input and output open to the service (M4 6.3). It returns
   * at once: a failure to start shows as an exit of the process. Only the
   * runner calls it, for `claude`. A kill of the run ends it, with all that
   * it started.
   */
  attach(
    runId: string,
    command: readonly string[],
    options: AttachOptions
  ): AttachedProcess
  /**
   * The value of the `CLAUDE_LABEL` of the image of the container of a run,
   * or null when the image has none (M4 6.12).
   */
  claudeVersion(runId: string): Promise<string | null>
  /**
   * The bytes of a file in the volume, or undefined when it does not exist. A
   * file over `maxBytes` is a `too_large` error, and the service takes no more
   * of it than that.
   */
  readFile(
    runId: string,
    path: string,
    maxBytes?: number
  ): Promise<Uint8Array | undefined>
  /**
   * Replaces a file, and makes its folders. The file keeps its mode, and a
   * symbolic link stays one: the write goes to the file that it names. A path
   * that cannot hold a file is a `bad_path` error.
   */
  writeFile(runId: string, path: string, bytes: Uint8Array): Promise<void>
  /**
   * Copies the volume of one run into a new volume for another run, for a
   * retry from the failed step (M4 6.5). The copy runs on `image`, the image
   * of the new run, as the image of the old run may be gone. A source with
   * no volume is a `no_sandbox` error, and a target with one is `exists`.
   */
  copyVolume(fromRunId: string, toRunId: string, image: string): Promise<void>
  /**
   * Deletes the container and keeps the volume, for a run that failed or was
   * cancelled (M4 6.6). Every command of the run ends. Nothing to delete is
   * not an error.
   */
  removeContainer(runId: string): Promise<void>
  /** Deletes the container and the volume. Nothing to delete is not an error. */
  remove(runId: string): Promise<void>
  /** Each container and volume of this service instance, for the sweeper. */
  list(): Promise<SandboxEntry[]>
  /**
   * The bytes that the volume of a run holds on the disk, for its disk limit
   * (M4 6.9). The volume needs no container.
   */
  volumeBytes(runId: string): Promise<number>
  /** The free bytes of the disk that holds the volumes. */
  freeDiskBytes(): Promise<number>
}

/** The prefix that the sweeper finds orphans by (M4 6.6). */
export const SANDBOX_PREFIX = "agents-run-"

/**
 * The label that names the service instance of each container, volume and
 * egress proxy. Two services can share one Podman account, and the sweeper of
 * one must not take the sandboxes of the other for orphans. A list shows only
 * the objects with the label of its own instance, so an object with no such
 * label is never removed as an orphan.
 */
export const INSTANCE_LABEL = "agents.instance"

const INSTANCE = /^[a-z0-9][a-z0-9_.-]{0,62}$/

/** Throws for an instance that is not a plain label value. */
export function checkInstance(instance: string): string {
  if (!INSTANCE.test(instance)) {
    throw new Error(
      `The sandbox instance ${JSON.stringify(instance)} is not valid: use 1 to 63 lower case letters, digits, '.', '_' or '-'.`
    )
  }
  return instance
}

/** True when the labels of a listed object name `instance`. */
export function hasInstance(
  labels: Record<string, string> | null | undefined,
  instance: string
): boolean {
  return labels?.[INSTANCE_LABEL] === instance
}

/** The name of the container and of the volume of a run. */
export function sandboxName(runId: string): string {
  return `${SANDBOX_PREFIX}${runId}`
}

export class SandboxError extends Error {
  constructor(
    readonly code:
      | "no_sandbox"
      | "exists"
      | "stopped"
      | "no_image"
      | "bad_path"
      | "too_large",
    message: string
  ) {
    super(message)
    this.name = "SandboxError"
  }
}

/** The error of a write to a path that cannot hold a file. */
export function badPath(path: string): SandboxError {
  return new SandboxError(
    "bad_path",
    `Cannot write ${JSON.stringify(path)}: it is a folder, a part of it is a file, or it is a link that leaves /work.`
  )
}

/** The error of a read of a file over the size that the caller takes. */
export function tooLarge(path: string, maxBytes: number): SandboxError {
  return new SandboxError(
    "too_large",
    `${JSON.stringify(path)} is larger than ${maxBytes} bytes.`
  )
}
