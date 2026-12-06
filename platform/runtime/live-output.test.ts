import { describe, expect, test } from "bun:test"
import { EventEmitter } from "node:events"
import { PassThrough, Readable } from "node:stream"

import {
  createLiveOutputFollower,
  evalCommand,
  matchCall,
  unquoteShell,
} from "./live-output"

import type { AttachedProcess } from "../sandbox/types"

// The shell string that `claude` 2.1.332 gave the command prefix for the
// tick loop of tests/fixtures/sdk/sandbox-builtins.jsonl, from the live run
// of scripts/record-sandbox.ts.
const tickShell = String.raw`source /work/.claude-config/shell-snapshots/snapshot-bash-1.sh 2>/dev/null || true && { \builtin shopt -u extglob 2>/dev/null || true; } && eval 'bun -e '"'"'for (let i = 1; i <= 12; i++) { console.log("tick " + i); await Bun.sleep(1000) }'"'"'' < /dev/null && pwd -P >| /tmp/claude-1-cwd`
const tick = `bun -e 'for (let i = 1; i <= 12; i++) { console.log("tick " + i); await Bun.sleep(1000) }'`

// Bug: the follower showed the output of one command under another call,
// when two Bash calls ran at the same time (M4 8, E2).
describe("the call of a live output file", () => {
  const calls = [
    { toolUseId: "a", command: "bun test", at: 1 },
    { toolUseId: "b", command: tick, at: 2 },
  ]

  test("the command in its quoted form finds its call", () => {
    expect(unquoteShell(tickShell)).toContain(tick)
    expect(matchCall(tickShell, calls)).toBe("b")
  })

  test("a string that holds no open command finds no call, unless one call is open and may take it", () => {
    const other = "eval 'ls -1' && pwd -P"
    expect(matchCall(other, calls, "alone")).toBeUndefined()
    expect(matchCall(other, calls.slice(0, 1))).toBeUndefined()
    expect(matchCall(other, calls.slice(0, 1), "alone")).toBe("a")
  })

  test("two open calls with the same command: the older one takes the file", () => {
    const twins = [
      { toolUseId: "late", command: "bun test", at: 5 },
      { toolUseId: "early", command: "bun test", at: 3 },
    ]
    expect(matchCall("eval 'bun test' && pwd -P", twins)).toBe("early")
  })

  test("ANSI-C and double quotes come out", () => {
    expect(unquoteShell(String.raw`echo $'a\nb' "c\"d" e\ f`)).toBe(
      'echo a\nb c"d e f',
    )
  })
})

// Bug: a Bash call of `pwd` took the output of any command, because every
// shell string of `claude` ends with `pwd -P >| <file>`.
test("only the eval word of the shell string is the command", () => {
  const shell = (command: string) =>
    `source /work/.claude-config/shell-snapshots/snapshot-bash-1.sh 2>/dev/null || true && eval '${command}' < /dev/null && pwd -P >| /tmp/claude-1-cwd`
  const calls = [
    { toolUseId: "pwd", command: "pwd", at: 1 },
    { toolUseId: "ls", command: "ls", at: 2 },
  ]
  expect(evalCommand(shell("ls -la"))).toBe("ls -la")
  expect(matchCall(shell("ls -la"), calls)).toBe("ls")
  expect(matchCall(shell("pwd"), calls)).toBe("pwd")
})

// Bug: the file of a short command that ended before a poll saw it went to
// the next Bash call with the same command, and showed the old output there.
test("a file of a call that ended does not go to the next call with the same command", async () => {
  let clock = 1_000_000
  const shell = "eval 'make' < /dev/null && pwd -P >| /tmp/claude-1-cwd"
  const id = (ms: number) => `${ms}000000-42`
  const listing: string[] = []
  const reads: string[][] = []
  const attach = (command: readonly string[]) => {
    reads.push(command.slice(command.indexOf("live-output") + 1))
    const out = Readable.from([Buffer.from(listing.join("\n") + "\n")])
    return Object.assign(new EventEmitter(), {
      stdin: new PassThrough(),
      stdout: out,
      killed: false,
      exitCode: null,
      kill: () => true,
    }) as unknown as AttachedProcess
  }
  const shown: string[] = []
  const follower = createLiveOutputFollower({
    attach,
    onOutput: (toolUseId) => shown.push(toolUseId),
    now: () => clock,
    intervalMs: 1,
  })
  // The first call ends before any poll lists its file.
  follower.start("first", "make")
  follower.end("first")
  clock += 10_000
  listing.push(`C ${id(1_000_100)} ${Buffer.from(shell).toString("base64")}`)
  follower.start("second", "make")
  await waitFor(() =>
    reads.some((args) => args.includes(`${id(1_000_100)}:rm`)),
  )
  follower.close()
  expect(reads.flat()).not.toContain(`${id(1_000_100)}:0`)
  expect(shown).toEqual([])
})

// Bug: a Bash call of `ls` showed the output of `ls -la /work/repo`, a call
// whose input was not there yet, because `ls` is part of its text.
test("a file waits a poll for the call of its own command before a shorter command takes it", async () => {
  const clock = 1_000_000
  const shell = (command: string) =>
    `source /work/.claude-config/shell-snapshots/snapshot-bash-1.sh 2>/dev/null || true && eval '${command}' < /dev/null && pwd -P >| /tmp/claude-1-cwd`
  const b64 = (text: string) => Buffer.from(text).toString("base64")
  // The file of the longer command sorts first, so it is matched first.
  const long = `${clock + 100}000000-41`
  const short = `${clock + 200}000000-42`
  const listing = [
    `C ${long} ${b64(shell("ls -la /work/repo"))}`,
    `C ${short} ${b64(shell("ls"))}`,
    `O ${long} 0 ${b64("total 0\n")}`,
    `O ${short} 0 ${b64("src\n")}`,
  ]
  const attach = () => {
    const out = Readable.from([Buffer.from(listing.join("\n") + "\n")])
    return Object.assign(new EventEmitter(), {
      stdin: new PassThrough(),
      stdout: out,
      killed: false,
      exitCode: null,
      kill: () => true,
    }) as unknown as AttachedProcess
  }
  const shown: string[] = []
  const follower = createLiveOutputFollower({
    attach,
    onOutput: (toolUseId, text) => shown.push(`${toolUseId}: ${text}`),
    now: () => clock,
    intervalMs: 1,
  })
  follower.start("ls", "ls")
  await waitFor(() => shown.length > 0)
  follower.close()
  expect(shown[0]).toBe("ls: src\n")
})

// Bug: a follower that fell far behind skipped ahead, and the page showed
// the output with a hole in it and no cut line.
test("a skip ahead marks the next text as cut, from a character start", async () => {
  const clock = 1_000_000
  const b64 = (text: string) => Buffer.from(text).toString("base64")
  const id = `${clock + 100}000000-41`
  const shell = `source /work/.claude-config/shell-snapshots/snapshot-bash-1.sh 2>/dev/null || true && eval 'yes' < /dev/null && pwd -P >| /tmp/claude-1-cwd`
  // Each poll reads one listing: first from the start, then a skip ahead
  // that lands in the middle of an "é" (0xc3 0xa9).
  const tail = Buffer.concat([Buffer.from([0xa9]), Buffer.from("t\ny\n")])
  const listings = [
    [`C ${id} ${b64(shell)}`],
    [`O ${id} 0 ${b64("y\n")}`],
    [`O ${id} 900000 ${tail.toString("base64")}`],
    [`O ${id} 900005 ${b64("z\n")}`],
  ]
  let polls = 0
  const attach = () => {
    const listing = listings[Math.min(polls++, listings.length - 1)] ?? []
    const out = Readable.from([Buffer.from(listing.join("\n") + "\n")])
    return Object.assign(new EventEmitter(), {
      stdin: new PassThrough(),
      stdout: out,
      killed: false,
      exitCode: null,
      kill: () => true,
    }) as unknown as AttachedProcess
  }
  const shown: [string, boolean][] = []
  const follower = createLiveOutputFollower({
    attach,
    onOutput: (_toolUseId, text, cut) => shown.push([text, cut]),
    now: () => clock,
    intervalMs: 1,
  })
  follower.start("yes", "yes")
  await waitFor(() => shown.length >= 3)
  follower.close()
  expect(shown.slice(0, 3)).toEqual([
    ["y\n", false],
    ["t\ny\n", true],
    ["z\n", false],
  ])
})

// Bug: with no open call, a sandbox that wrote an old file for each read
// made the follower read the folder again with no pause.
test("a follower with no open call waits between reads", async () => {
  let n = 0
  let reads = 0
  const attach = () => {
    reads++
    // Each read lists a new file from before the stream, which is dropped.
    const line = `C ${1_000 + n++}000000-1 ${Buffer.from("eval 'x'").toString("base64")}`
    const out = Readable.from([Buffer.from(line + "\n")])
    return Object.assign(new EventEmitter(), {
      stdin: new PassThrough(),
      stdout: out,
      killed: false,
      exitCode: null,
      kill: () => true,
    }) as unknown as AttachedProcess
  }
  const follower = createLiveOutputFollower({
    attach,
    onOutput: () => {},
    now: () => 1_000_000,
    intervalMs: 50,
  })
  follower.start("a", "make")
  follower.end("a")
  await Bun.sleep(200)
  follower.close()
  expect(reads).toBeLessThan(10)
})

async function waitFor(done: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !done(); i++) await Bun.sleep(5)
  expect(done()).toBe(true)
}
