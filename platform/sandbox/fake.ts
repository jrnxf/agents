// A sandbox that keeps each volume in memory and plays scripted command
// results (M4 6.2, 10). The unit and integration tests use it, so they need
// no Podman. It starts no process.
//
// A script answers each exec. It can end the command at once, leave it
// running for the test to end later with `finish`, or mark it lost, as after
// a stop of the host. A command writes no file: a test that needs one writes
// it with writeFile.

import { inVolume } from "./paths"
import {
  badPath,
  tooLarge,
  SandboxError,
  type CommandStatus,
  type ExecLimits,
  type Sandbox,
  type SandboxEntry,
  type SandboxSpec,
} from "./types"

/** How a command ended. Default: before its limit, at once. */
type FakeEnd = { timedOut?: boolean; durationMs?: number }

export type FakeCommandResult =
  | ({ exitCode: number; output?: string } & FakeEnd)
  | { state: "running"; output?: string }
  | { state: "lost"; output?: string }

export type FakeScript = (call: {
  runId: string
  callId: string
  command: string
  limits: ExecLimits
}) => FakeCommandResult

export type FakeSandbox = Sandbox & {
  /** Ends a running command with an exit code and more output. */
  finish(
    runId: string,
    callId: string,
    exitCode: number,
    output?: string,
    end?: FakeEnd
  ): void
  /** Marks a command lost, as when the host stopped during it. */
  lose(runId: string, callId: string): void
  /** Every command of a run, in the order of exec. */
  commands(runId: string): string[]
  /** The state of the container of a run, or undefined with no volume. */
  state(runId: string): FakeRun["container"] | undefined
  /** Adds bytes to a volume with no file, as the output of a command does. */
  grow(runId: string, bytes: number): void
  /** The free bytes of the disk. Default: far more than any limit. */
  setFreeDisk(bytes: number): void
}

type FakeRun = {
  spec: SandboxSpec
  createdAt: Date
  container: "running" | "stopped" | "removed"
  files: Map<string, Uint8Array>
  calls: Map<string, { command: string; status: CommandStatus }>
  /** The bytes of the volume that no file in `files` holds. */
  grown: number
}

const endAtOnce: FakeScript = () => ({ exitCode: 0 })

function ended(
  exitCode: number,
  output: string,
  { timedOut = false, durationMs = 0 }: FakeEnd = {}
): CommandStatus {
  return { state: "ended", exitCode, timedOut, durationMs, output }
}

export function createFakeSandbox(
  options: {
    script?: FakeScript
    now?: () => Date
    /** The tools of each image that has the tools label. */
    imageTools?: Record<string, string[]>
  } = {}
): FakeSandbox {
  const script = options.script ?? endAtOnce
  const now = options.now ?? (() => new Date())
  const runs = new Map<string, FakeRun>()
  let freeDisk = Number.MAX_SAFE_INTEGER

  function volume(runId: string): FakeRun {
    const run = runs.get(runId)
    if (!run) {
      throw new SandboxError("no_sandbox", `No sandbox for run ${runId}.`)
    }
    return run
  }

  function container(runId: string): FakeRun {
    const run = volume(runId)
    if (run.container === "removed") {
      throw new SandboxError("no_sandbox", `No container for run ${runId}.`)
    }
    return run
  }

  function running(runId: string): FakeRun {
    const run = container(runId)
    if (run.container === "stopped") {
      throw new SandboxError(
        "stopped",
        `The sandbox of run ${runId} is stopped.`
      )
    }
    return run
  }

  // A stop of the container ends every process in it, so a command that ran
  // has no exit code: the same record as after a stop of the host.
  function loseRunning(run: FakeRun) {
    for (const call of run.calls.values()) {
      if (call.status.state === "running") {
        call.status = { state: "lost", output: call.status.output }
      }
    }
  }

  return {
    // A volume with no container is the copy of a retry: the container goes
    // on it.
    async create(runId, spec) {
      const run = runs.get(runId)
      if (run && run.container !== "removed") {
        throw new SandboxError("exists", `Run ${runId} has a sandbox.`)
      }
      if (run) {
        Object.assign(run, { spec, container: "running" })
        return
      }
      runs.set(runId, {
        spec,
        createdAt: now(),
        container: "running",
        files: new Map(),
        calls: new Map(),
        grown: 0,
      })
    },

    async start(runId) {
      container(runId).container = "running"
    },

    async stop(runId) {
      const run = container(runId)
      loseRunning(run)
      run.container = "stopped"
    },

    async exec(runId, callId, command, limits) {
      const run = running(runId)
      const result = script({ runId, callId, command, limits })
      const output = result.output ?? ""
      const status: CommandStatus =
        "exitCode" in result
          ? ended(result.exitCode, output, result)
          : { state: result.state, output }
      run.calls.set(callId, { command, status })
    },

    async status(runId, callId) {
      return volume(runId).calls.get(callId)?.status ?? { state: "none" }
    },

    async kill(runId, callId) {
      const run = running(runId)
      for (const [id, call] of run.calls) {
        if (callId !== undefined && id !== callId) continue
        if (call.status.state !== "running") continue
        // The wrapper writes the exit code of a killed command: 128 + SIGKILL.
        call.status = ended(137, call.status.output)
      }
    },

    // Files by their absolute path, as Podman resolves them.
    async readFile(runId, path, maxBytes = Infinity) {
      const absolute = inVolume(path)
      const bytes = running(runId).files.get(absolute)
      if (bytes && bytes.length > maxBytes) throw tooLarge(path, maxBytes)
      return bytes && new Uint8Array(bytes)
    },

    async writeFile(runId, path, bytes) {
      const absolute = inVolume(path)
      const run = running(runId)
      for (const file of run.files.keys()) {
        // The path is a folder, or goes through a file.
        if (
          file.startsWith(`${absolute}/`) ||
          absolute.startsWith(`${file}/`)
        ) {
          throw badPath(path)
        }
      }
      run.files.set(absolute, new Uint8Array(bytes))
    },

    async copyVolume(fromRunId, toRunId, image) {
      const from = volume(fromRunId)
      if (runs.has(toRunId)) {
        throw new SandboxError("exists", `Run ${toRunId} has a sandbox.`)
      }
      const files = new Map<string, Uint8Array>()
      for (const [path, bytes] of from.files)
        files.set(path, new Uint8Array(bytes))
      // The copy has the records and no process, so a command that ran at
      // the copy is lost in it.
      const calls: FakeRun["calls"] = new Map()
      for (const [callId, { command, status }] of from.calls) {
        calls.set(callId, {
          command,
          status:
            status.state === "running"
              ? { state: "lost", output: status.output }
              : { ...status },
        })
      }
      runs.set(toRunId, {
        spec: { ...from.spec, image },
        createdAt: now(),
        container: "removed",
        files,
        calls,
        grown: from.grown,
      })
    },

    async removeContainer(runId) {
      const run = runs.get(runId)
      if (!run) return
      loseRunning(run)
      run.container = "removed"
    },

    async remove(runId) {
      runs.delete(runId)
    },

    async list() {
      const entries: SandboxEntry[] = []
      for (const [runId, run] of runs) {
        entries.push({ kind: "volume", runId, createdAt: run.createdAt })
        if (run.container !== "removed") {
          entries.push({ kind: "container", runId, createdAt: run.createdAt })
        }
      }
      return entries
    },

    async volumeBytes(runId) {
      const run = volume(runId)
      let bytes = run.grown
      for (const file of run.files.values()) bytes += file.length
      return bytes
    },

    async freeDiskBytes() {
      return freeDisk
    },

    async storage() {
      let usedBytes = 0
      for (const run of runs.values()) {
        usedBytes += run.grown
        for (const file of run.files.values()) usedBytes += file.length
      }
      return {
        usedBytes,
        totalBytes: usedBytes + freeDisk,
        freeBytes: freeDisk,
      }
    },

    async imageTools(image) {
      return options.imageTools?.[image]
    },

    grow(runId, bytes) {
      volume(runId).grown += bytes
    },

    setFreeDisk(bytes) {
      freeDisk = bytes
    },

    finish(runId, callId, exitCode, output = "", end) {
      const call = volume(runId).calls.get(callId)
      if (call?.status.state !== "running") {
        throw new Error(`Command ${callId} of run ${runId} is not running.`)
      }
      call.status = ended(exitCode, call.status.output + output, end)
    },

    lose(runId, callId) {
      const call = volume(runId).calls.get(callId)
      if (call?.status.state !== "running") {
        throw new Error(`Command ${callId} of run ${runId} is not running.`)
      }
      call.status = { state: "lost", output: call.status.output }
    },

    state(runId) {
      return runs.get(runId)?.container
    },

    commands(runId) {
      return [...volume(runId).calls.values()].map((call) => call.command)
    },
  }
}
