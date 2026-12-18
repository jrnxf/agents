// A sandbox that keeps each volume in memory and plays scripted command
// results (M4 6.2, 10). The unit and integration tests use it, so they need
// no Podman. It starts no process.
//
// A script answers each exec. It can end the command at once, leave it
// running for the test to end later with `finish`, or mark it lost, as after
// a stop of the host. A command writes no file: a test that needs one writes
// it with writeFile.
//
// An attach (M4 6.3) gives a fake process with open streams, which the test
// drives, or the process that the `attach` option makes. A kill of the run
// ends each attached process that still runs, as the wrapper does.

import { EventEmitter } from "node:events"
import { PassThrough } from "node:stream"

import { sandboxBuildHash } from "./image-fit"
import { inFolder, inVolume, SKILLS, skillSetName } from "./paths"
import {
  badPath,
  tooLarge,
  SandboxError,
  type AttachedProcess,
  type AttachOptions,
  type CommandStatus,
  type ExecLimits,
  type Sandbox,
  type SandboxEntry,
  type SandboxMemory,
  type SandboxSpec,
  type SkillSetFile,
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

/** One attach, as the fake saw it. */
export type FakeAttach = {
  runId: string
  command: readonly string[]
  options: AttachOptions
  process: FakeProcess
}

/**
 * A process with the shape of a Node `ChildProcess`, for the SDK. The test
 * reads its stdin, writes its stdout and ends it with `exit`.
 */
export type FakeProcess = AttachedProcess & {
  /** Ends the process with a code or a signal, one time. */
  exit(code: number | null, signal?: NodeJS.Signals | null): void
}

type Listener = Parameters<EventEmitter["on"]>[1]

export function createFakeProcess(): FakeProcess {
  const events = new EventEmitter()
  const stdin = new PassThrough()
  const stdout = new PassThrough()
  let exitCode: number | null = null
  let signalCode: NodeJS.Signals | null = null
  let killed = false
  let ended = false
  const exit = (code: number | null, signal: NodeJS.Signals | null = null) => {
    if (ended) return
    ended = true
    exitCode = code
    signalCode = signal
    stdout.end()
    events.emit("exit", code, signal)
  }
  return {
    stdin,
    stdout,
    get killed() {
      return killed
    },
    get exitCode() {
      return exitCode
    },
    get signalCode() {
      return signalCode
    },
    kill(signal) {
      if (ended) return false
      killed = true
      // As in Node: the exit comes after the call returns.
      queueMicrotask(() => exit(null, signal))
      return true
    },
    on(event: string, listener: Listener) {
      events.on(event, listener)
    },
    once(event: string, listener: Listener) {
      events.once(event, listener)
    },
    off(event: string, listener: Listener) {
      events.off(event, listener)
    },
    exit,
  } as FakeProcess
}

export type FakeSandbox = Sandbox & {
  /** Every attach of a run, in order. */
  attaches(runId: string): FakeAttach[]
  /**
   * Builds the image again with this label. A container made after it has
   * the label, and a container made before keeps its own, as in Podman.
   */
  setClaudeVersion(version: string | null): void
  /** Ends a running command with an exit code and more output. */
  finish(
    runId: string,
    callId: string,
    exitCode: number,
    output?: string,
    end?: FakeEnd,
  ): void
  /** Marks a command lost, as when the host stopped during it. */
  lose(runId: string, callId: string): void
  /** The state of the container of a run, or undefined with no volume. */
  state(runId: string): FakeRun["container"] | undefined
  /** Adds bytes to a volume with no file, as the output of a command does. */
  grow(runId: string, bytes: number): void
  /** The free bytes of the disk. Default: far more than any limit. */
  setFreeDisk(bytes: number): void
  /** What `memory` gives for a run. Default: no kill and no peak. */
  setMemory(runId: string, memory: SandboxMemory): void
  /** The skill set in the skill folder of a run, by its container path. */
  skillSet(
    runId: string,
  ): { path: string; files: readonly SkillSetFile[] } | undefined
}

type FakeRun = {
  spec: SandboxSpec
  /** The `claude` label of the image that the container was made from. */
  claude: string | null
  createdAt: Date
  container: "running" | "stopped" | "removed"
  files: Map<string, Uint8Array>
  calls: Map<string, { status: CommandStatus }>
  attaches: FakeAttach[]
  /** The bytes of the volume that no file in `files` holds. */
  grown: number
  /**
   * The skill set in the skill folder, which is outside the volume: a copy
   * does not take it along.
   */
  skills?: { path: string; files: readonly SkillSetFile[] }
}

const endAtOnce: FakeScript = () => ({ exitCode: 0 })

function ended(
  exitCode: number,
  output: string,
  { timedOut = false, durationMs = 0 }: FakeEnd = {},
): CommandStatus {
  return { state: "ended", exitCode, timedOut, durationMs, output }
}

export function createFakeSandbox(
  options: {
    script?: FakeScript
    now?: () => Date
    /** The process of an attach. Default: a fake process that waits. */
    attach?: (call: Omit<FakeAttach, "process">) => FakeProcess
    /** The label of the image. Default: null, an image with no `claude`. */
    claudeVersion?: string | null
    /** The tools of each image that has the tools label. */
    imageTools?: Record<string, string[]>
  } = {},
): FakeSandbox {
  const script = options.script ?? endAtOnce
  let claudeVersion = options.claudeVersion ?? null
  const now = options.now ?? (() => new Date())
  const runs = new Map<string, FakeRun>()
  let freeDisk = Number.MAX_SAFE_INTEGER
  const memories = new Map<string, SandboxMemory>()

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
        `The sandbox of run ${runId} is stopped.`,
      )
    }
    return run
  }

  function endAttached(run: FakeRun) {
    for (const { process } of run.attaches) process.exit(null, "SIGKILL")
  }

  // A stop of the container ends every process in it, so a command that ran
  // has no exit code: the same record as after a stop of the host.
  function loseRunning(run: FakeRun) {
    endAttached(run)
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
        Object.assign(run, {
          spec,
          claude: claudeVersion,
          container: "running",
        })
        return
      }
      runs.set(runId, {
        spec,
        claude: claudeVersion,
        createdAt: now(),
        container: "running",
        files: new Map(),
        calls: new Map(),
        attaches: [],
        grown: 0,
      })
    },

    async start(runId) {
      container(runId).container = "running"
    },

    async fits(runId, spec) {
      const run = runs.get(runId)
      if (run === undefined || run.container === "removed") return false
      return (
        run.spec.image === spec.image &&
        run.spec.model?.socketDir === spec.model?.socketDir &&
        run.spec.egress?.socketDir === spec.egress?.socketDir &&
        (run.spec.skills === true) === (spec.skills === true)
      )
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
      run.calls.set(callId, { status })
    },

    async status(runId, callId) {
      return volume(runId).calls.get(callId)?.status ?? { state: "none" }
    },

    async kill(runId, callId) {
      const run = running(runId)
      if (callId === undefined) endAttached(run)
      for (const [id, call] of run.calls) {
        if (callId !== undefined && id !== callId) continue
        if (call.status.state !== "running") continue
        // The wrapper writes the exit code of a killed command: 128 + SIGKILL.
        call.status = ended(137, call.status.output)
      }
    },

    attach(runId, command, attachOptions) {
      const run = running(runId)
      const call = { runId, command: [...command], options: attachOptions }
      const process = options.attach?.(call) ?? createFakeProcess()
      run.attaches.push({ ...call, process })
      return process
    },

    async imageLabels(runId) {
      // The fake image is built from the build files of this checkout.
      return {
        claude: container(runId).claude,
        liveOutput: true,
        build: sandboxBuildHash(),
      }
    },

    attaches(runId) {
      return [...volume(runId).attaches]
    },

    setClaudeVersion(version) {
      claudeVersion = version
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

    async writeNewFile(runId, dir, name, bytes) {
      const folder = inVolume(dir)
      const path = `${folder}/${name}`
      if (folder !== dir || name.includes("/")) throw badPath(path)
      const run = running(runId)
      for (const file of run.files.keys()) {
        // The folder is a file, or goes through one.
        if (file === folder || folder.startsWith(`${file}/`)) {
          throw badPath(path)
        }
        // A file or a folder has the name.
        if (file === path || file.startsWith(`${path}/`)) return false
      }
      run.files.set(path, new Uint8Array(bytes))
      return true
    },

    async removeFile(runId, dir, name) {
      const folder = inVolume(dir)
      const path = `${folder}/${name}`
      if (folder !== dir || name.includes("/")) throw badPath(path)
      return running(runId).files.delete(path)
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
      for (const [callId, { status }] of from.calls) {
        calls.set(callId, {
          status:
            status.state === "running"
              ? { state: "lost", output: status.output }
              : { ...status },
        })
      }
      runs.set(toRunId, {
        spec: { ...from.spec, image },
        claude: claudeVersion,
        createdAt: now(),
        container: "removed",
        files,
        calls,
        attaches: [],
        grown: from.grown,
      })
    },

    async removeContainer(runId) {
      const run = runs.get(runId)
      if (!run) return
      loseRunning(run)
      run.container = "removed"
    },

    async writeSkills(runId, files) {
      const run = runs.get(runId)
      if (run?.spec.skills !== true) {
        throw new SandboxError(
          "no_sandbox",
          `The sandbox of run ${runId} has no skill folder.`,
        )
      }
      const paths = new Set<string>()
      for (const file of files) {
        if (inFolder(SKILLS, file.path) === null || paths.has(file.path)) {
          throw badPath(file.path)
        }
        paths.add(file.path)
      }
      const path = `${SKILLS}/${skillSetName(files)}`
      run.skills = {
        path,
        files: files.map((file) => ({
          ...file,
          bytes: new Uint8Array(file.bytes),
        })),
      }
      return path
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

    async memory(runId) {
      volume(runId)
      return (
        memories.get(runId) ?? {
          oomKills: 0,
          ooms: 0,
          pool: null,
          peakBytes: null,
          limitBytes: null,
        }
      )
    },

    async poolProblem() {
      return null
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

    setMemory(runId, memory) {
      memories.set(runId, memory)
    },

    setFreeDisk(bytes) {
      freeDisk = bytes
    },

    skillSet(runId) {
      return runs.get(runId)?.skills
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
  }
}
