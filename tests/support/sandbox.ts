// One contract for every Sandbox (M4 6.2, 10). It runs against the fake in
// `bun test` and against Podman in `bun run test:sandbox`, so the fake that
// the other tests rely on behaves like the real boundary.
//
// The bug it catches: "a test passes against the fake, and the same flow
// fails in the real sandbox", because the two disagree on a state after a
// stop, a kill, a copy or a remove.
//
// The fake runs no command. It plays the results of the commands in
// CONTRACT_COMMANDS, which the real sandbox must produce.

import { afterEach, describe, expect, test } from "bun:test"
import { randomUUID } from "node:crypto"

import {
  SandboxError,
  type CommandStatus,
  type FakeScript,
  type Sandbox,
  type SandboxSpec,
} from "../../platform/sandbox"

import type { ToolSandbox } from "../../platform/define"

/** Commands the contract runs, with the result a real sandbox gives. */
export const CONTRACT_COMMANDS = {
  ends: {
    command: "printf 'one\\ntwo'; exit 3",
    exitCode: 3,
    output: "one\ntwo",
  },
  runs: { command: "sleep 300" },
  slow: { command: "echo started; sleep 300", output: "started\n" },
} as const

/** The script that makes the fake play CONTRACT_COMMANDS. */
export const contractScript: FakeScript = ({ command, limits }) => {
  if (command === CONTRACT_COMMANDS.ends.command) {
    return {
      exitCode: CONTRACT_COMMANDS.ends.exitCode,
      output: CONTRACT_COMMANDS.ends.output,
    }
  }
  if (command === CONTRACT_COMMANDS.runs.command) return { state: "running" }
  if (command === CONTRACT_COMMANDS.slow.command) {
    return {
      exitCode: 137,
      output: CONTRACT_COMMANDS.slow.output,
      timedOut: true,
      durationMs: limits.timeoutSeconds * 1000,
    }
  }
  throw new Error(`The contract has no result for ${command}.`)
}

export type ContractTarget = {
  name: string
  sandbox: Sandbox
  spec: SandboxSpec
  /** The time limit of one test. Podman needs seconds, the fake none. */
  timeoutMs: number
}

/** The sandbox of one run, as the platform binds it for a tool. */
export function toolSandbox(
  sandbox: Sandbox,
  runId: string,
  commandSec: number,
): ToolSandbox {
  return {
    commandSec,
    exec: (callId, command, limits) =>
      sandbox.exec(runId, callId, command, limits),
    status: (callId) => sandbox.status(runId, callId),
    kill: (callId) => sandbox.kill(runId, callId),
    readFile: (path, maxBytes) => sandbox.readFile(runId, path, maxBytes),
    writeFile: (path, bytes) => sandbox.writeFile(runId, path, bytes),
  }
}

/** A service instance of a test, which no real service uses. */
export function testInstance(): string {
  return `test-${randomUUID().slice(0, 8)}`
}

/** A run id that a person can tell apart from a real one. */
export function testRunId(): string {
  return `test-${randomUUID()}`
}

const LIMITS = { timeoutSeconds: 600 }

/** Polls the status of a command until it no longer runs. */
export async function waitForEnd(
  sandbox: Sandbox,
  runId: string,
  callId: string,
  timeoutMs = 20_000,
): Promise<CommandStatus> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const status = await sandbox.status(runId, callId)
    if (status.state !== "running") return status
    if (Date.now() > deadline) {
      throw new Error(`Command ${callId} still runs after ${timeoutMs} ms.`)
    }
    await Bun.sleep(50)
  }
}

/** Runs one command to its end and returns its status. */
export async function runToEnd(
  sandbox: Sandbox,
  runId: string,
  command: string,
  timeoutSeconds = 60,
): Promise<CommandStatus> {
  const callId = `call_${randomUUID().replaceAll("-", "")}`
  await sandbox.exec(runId, callId, command, { timeoutSeconds })
  return waitForEnd(sandbox, runId, callId, timeoutSeconds * 1000 + 5000)
}

async function rejectsWith(
  promise: Promise<unknown>,
  code: SandboxError["code"],
) {
  const error = await promise.then(
    () => undefined,
    (caught: unknown) => caught,
  )
  expect(error).toBeInstanceOf(SandboxError)
  expect((error as SandboxError).code).toBe(code)
}

const bytes = (text: string) => new TextEncoder().encode(text)

/** The end of a command that something killed before its time limit. */
const KILLED = {
  state: "ended" as const,
  exitCode: 137,
  timedOut: false,
  durationMs: expect.any(Number),
  output: "",
}

export function sandboxContract(target: ContractTarget) {
  const { sandbox, spec, timeoutMs } = target
  const made: string[] = []

  async function created(): Promise<string> {
    const runId = testRunId()
    made.push(runId)
    await sandbox.create(runId, spec)
    return runId
  }

  afterEach(async () => {
    for (const runId of made.splice(0)) await sandbox.remove(runId)
  })

  describe(`the ${target.name} sandbox`, () => {
    // The disk limit of a workspace is a measure of its volume, and a new
    // run needs free disk (M4 6.9). A measure that misses files lets one run
    // fill the disk.
    test(
      "a volume measures at least the bytes of its files, also with no container",
      async () => {
        const runId = await created()
        const before = await sandbox.volumeBytes(runId)
        // Random bytes, which no file system can store in less space.
        const data = new Uint8Array(1 << 20)
        for (let at = 0; at < data.length; at += 1 << 16) {
          crypto.getRandomValues(data.subarray(at, at + (1 << 16)))
        }
        await sandbox.writeFile(runId, "repo/big.bin", data)
        await sandbox.removeContainer(runId)
        expect(await sandbox.volumeBytes(runId)).toBeGreaterThanOrEqual(
          before + data.length,
        )
        expect(await sandbox.freeDiskBytes()).toBeGreaterThan(0)
        await sandbox.remove(runId)
        await rejectsWith(sandbox.volumeBytes(runId), "no_sandbox")
      },
      timeoutMs,
    )

    test(
      "a file goes in and comes out with the same bytes, and a write replaces it",
      async () => {
        const runId = await created()
        const binary = new Uint8Array([0, 255, 10, 13, 1, 128, 0])
        await sandbox.writeFile(runId, "repo/deep/a.bin", binary)
        expect(await sandbox.readFile(runId, "repo/deep/a.bin")).toEqual(binary)
        await sandbox.writeFile(runId, "repo/deep/a.bin", bytes("new"))
        expect(await sandbox.readFile(runId, "repo/deep/a.bin")).toEqual(
          bytes("new"),
        )
        expect(await sandbox.readFile(runId, "repo/none.txt")).toBeUndefined()
      },
      timeoutMs,
    )

    // A tool can name a file by its path under /work or by a path relative
    // to it. Both must reach the same file.
    test(
      "a path under /work and the same path relative to /work name one file, and a path outside /work fails",
      async () => {
        const runId = await created()
        await sandbox.writeFile(runId, "/work/repo/same.txt", bytes("one"))
        expect(await sandbox.readFile(runId, "repo/same.txt")).toEqual(
          bytes("one"),
        )
        await sandbox.writeFile(runId, "repo/./x/../same.txt", bytes("two"))
        expect(await sandbox.readFile(runId, "/work/repo/same.txt")).toEqual(
          bytes("two"),
        )
        for (const outside of ["/tmp/a.txt", "../a.txt", "/work"]) {
          await expect(
            sandbox.writeFile(runId, outside, bytes("x")),
          ).rejects.toThrow(/outside/)
          await expect(sandbox.readFile(runId, outside)).rejects.toThrow(
            /outside/,
          )
        }
      },
      timeoutMs,
    )

    // The limit keeps a huge file out of the memory of the service, so both
    // sandboxes must hold it.
    test(
      "a read with a size limit gives a file up to that size, and fails with too_large above it",
      async () => {
        const runId = await created()
        await sandbox.writeFile(runId, "repo/four.txt", bytes("four"))
        expect(await sandbox.readFile(runId, "repo/four.txt", 4)).toEqual(
          bytes("four"),
        )
        await rejectsWith(
          sandbox.readFile(runId, "repo/four.txt", 3),
          "too_large",
        )
        expect(
          await sandbox.readFile(runId, "repo/none.txt", 3),
        ).toBeUndefined()
      },
      timeoutMs,
    )

    // A write that reports success must have written the file. The file
    // tools give this error to the model, so both sandboxes use its code.
    test(
      "a write to a folder, or below a file, fails with bad_path and changes nothing",
      async () => {
        const runId = await created()
        await sandbox.writeFile(runId, "repo/dir/a.txt", bytes("a"))
        for (const path of ["repo/dir", "repo/dir/a.txt/b.txt"]) {
          await rejectsWith(
            sandbox.writeFile(runId, path, bytes("b")),
            "bad_path",
          )
          expect(await sandbox.readFile(runId, path)).toBeUndefined()
        }
        expect(await sandbox.readFile(runId, "repo/dir/a.txt")).toEqual(
          bytes("a"),
        )
      },
      timeoutMs,
    )

    test(
      "a command ends with its exit code and output, and an unknown call has no record",
      async () => {
        const runId = await created()
        const { command, exitCode, output } = CONTRACT_COMMANDS.ends
        await sandbox.exec(runId, "call_ends", command, LIMITS)
        expect(await waitForEnd(sandbox, runId, "call_ends")).toEqual({
          state: "ended",
          exitCode,
          timedOut: false,
          durationMs: expect.any(Number),
          output,
        })
        expect(await sandbox.status(runId, "call_never")).toEqual({
          state: "none",
        })
      },
      timeoutMs,
    )

    test(
      "a command over its time limit ends as a result that says so, with its output so far",
      async () => {
        const runId = await created()
        const { command, output } = CONTRACT_COMMANDS.slow
        await sandbox.exec(runId, "call_slow", command, { timeoutSeconds: 1 })
        const status = await waitForEnd(sandbox, runId, "call_slow")
        expect(status).toEqual({
          state: "ended",
          exitCode: 137,
          timedOut: true,
          durationMs: expect.any(Number),
          output,
        })
        if (status.state !== "ended") return
        expect(status.durationMs).toBeGreaterThanOrEqual(1000)
      },
      timeoutMs,
    )

    test(
      "kill ends one command, and kill with no call ends every command",
      async () => {
        const runId = await created()
        const { command } = CONTRACT_COMMANDS.runs
        for (const callId of ["call_a", "call_b", "call_c"]) {
          await sandbox.exec(runId, callId, command, LIMITS)
        }
        await sandbox.kill(runId, "call_a")
        expect(await sandbox.status(runId, "call_a")).toEqual(KILLED)
        expect((await sandbox.status(runId, "call_b")).state).toBe("running")
        await sandbox.kill(runId)
        for (const callId of ["call_b", "call_c"]) {
          expect(await sandbox.status(runId, callId)).toEqual(KILLED)
        }
      },
      timeoutMs,
    )

    test(
      "a stop loses a running command and keeps the files, and a start brings the container back",
      async () => {
        const runId = await created()
        await sandbox.writeFile(runId, "repo/kept.txt", bytes("kept"))
        await sandbox.exec(
          runId,
          "call_runs",
          CONTRACT_COMMANDS.runs.command,
          LIMITS,
        )
        await sandbox.stop(runId)
        expect(await sandbox.status(runId, "call_runs")).toEqual({
          state: "lost",
          output: "",
        })
        await rejectsWith(sandbox.readFile(runId, "repo/kept.txt"), "stopped")
        await rejectsWith(
          sandbox.exec(runId, "call_x", CONTRACT_COMMANDS.ends.command, LIMITS),
          "stopped",
        )
        await sandbox.start(runId)
        expect(await sandbox.readFile(runId, "repo/kept.txt")).toEqual(
          bytes("kept"),
        )
        expect((await sandbox.status(runId, "call_runs")).state).toBe("lost")
      },
      timeoutMs,
    )

    // A failed run keeps its volume for a retry and loses its container
    // (M4 6.6).
    test(
      "a removal of the container keeps the volume and loses a running command, and a copy of that volume has the files",
      async () => {
        const runId = await created()
        await sandbox.writeFile(runId, "repo/kept.txt", bytes("kept"))
        await sandbox.exec(
          runId,
          "call_runs",
          CONTRACT_COMMANDS.runs.command,
          LIMITS,
        )
        await sandbox.removeContainer(runId)
        await sandbox.removeContainer(runId)
        expect(
          (await sandbox.list())
            .filter((entry) => entry.runId === runId)
            .map((entry) => entry.kind),
        ).toEqual(["volume"])
        expect(await sandbox.status(runId, "call_runs")).toEqual({
          state: "lost",
          output: "",
        })
        await rejectsWith(sandbox.start(runId), "no_sandbox")

        const to = testRunId()
        made.push(to)
        await sandbox.copyVolume(runId, to, spec.image)
        await sandbox.create(to, spec)
        expect(await sandbox.readFile(to, "repo/kept.txt")).toEqual(
          bytes("kept"),
        )
      },
      timeoutMs,
    )

    test(
      "a copy of the volume has the files and the records, and a change to it leaves the source as it was",
      async () => {
        const from = await created()
        await sandbox.writeFile(from, "repo/a.txt", bytes("from"))
        await sandbox.exec(
          from,
          "call_ends",
          CONTRACT_COMMANDS.ends.command,
          LIMITS,
        )
        await waitForEnd(sandbox, from, "call_ends")

        const to = testRunId()
        made.push(to)
        await sandbox.copyVolume(from, to, spec.image)
        await rejectsWith(sandbox.copyVolume(from, to, spec.image), "exists")
        await sandbox.create(to, spec)
        expect(await sandbox.readFile(to, "repo/a.txt")).toEqual(bytes("from"))
        expect((await sandbox.status(to, "call_ends")).state).toBe("ended")

        await sandbox.writeFile(to, "repo/a.txt", bytes("to"))
        expect(await sandbox.readFile(from, "repo/a.txt")).toEqual(
          bytes("from"),
        )
      },
      timeoutMs,
    )

    // Bug: a retry of a run whose volume is gone starts on an empty
    // workspace with no error.
    test(
      "a copy from a run with no volume fails and makes no volume",
      async () => {
        const from = testRunId()
        const to = testRunId()
        made.push(from, to)
        await rejectsWith(
          sandbox.copyVolume(from, to, spec.image),
          "no_sandbox",
        )
        expect(
          (await sandbox.list()).filter(
            (entry) => entry.runId === from || entry.runId === to,
          ),
        ).toEqual([])
      },
      timeoutMs,
    )

    // A retry must not wait for a command that runs only in the failed run.
    test(
      "a command that runs at the copy is lost in the copy, and its end in the source leaves the copy as it was",
      async () => {
        const from = await created()
        await sandbox.exec(
          from,
          "call_runs",
          CONTRACT_COMMANDS.runs.command,
          LIMITS,
        )

        const to = testRunId()
        made.push(to)
        await sandbox.copyVolume(from, to, spec.image)
        await sandbox.create(to, spec)
        expect(await sandbox.status(to, "call_runs")).toEqual({
          state: "lost",
          output: "",
        })

        await sandbox.kill(from, "call_runs")
        expect(await sandbox.status(from, "call_runs")).toEqual(KILLED)
        expect(await sandbox.status(to, "call_runs")).toEqual({
          state: "lost",
          output: "",
        })
      },
      timeoutMs,
    )

    test(
      "create twice fails, list shows the run, and remove leaves nothing and can run again",
      async () => {
        const runId = await created()
        await rejectsWith(sandbox.create(runId, spec), "exists")
        // A scratch volume of /tmp is a detail of Podman, which the fake
        // does not have. The remove below must still take it.
        const mine = (await sandbox.list()).filter(
          (entry) => entry.runId === runId && entry.kind !== "scratch",
        )
        expect(mine.map((entry) => entry.kind).toSorted()).toEqual([
          "container",
          "volume",
        ])

        await sandbox.remove(runId)
        await sandbox.remove(runId)
        expect(
          (await sandbox.list()).filter((entry) => entry.runId === runId),
        ).toEqual([])
        await rejectsWith(sandbox.status(runId, "call_a"), "no_sandbox")
        await rejectsWith(sandbox.start(runId), "no_sandbox")
        await rejectsWith(
          sandbox.exec(runId, "call_a", CONTRACT_COMMANDS.ends.command, LIMITS),
          "no_sandbox",
        )
      },
      timeoutMs,
    )
  })
}
